import test from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  createAssistantMessageEventStream,
} from "@earendil-works/pi-ai";
import { testModel } from "./assistant.ts";
import { fixture } from "./fixture.ts";
import { registry } from "./tools.ts";
import { runPi } from "../packages/runtimes/pi.ts";
import { uid } from "../packages/storage/index.ts";

// Valid 1x1 red PNG
const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

function fullTools(core: any, ctrl: AbortController) {
  core.conversations.change("main", { permission: "full" });
  return registry(core, "main", uid(), ctrl.signal);
}

test("read supports 1-indexed line offset/limit and files larger than 2 MB", async (t) => {
  const { core, home } = fixture(t);
  const ctrl = new AbortController();
  t.after(() => ctrl.abort());
  const dir = join(home, "workspace");
  const bigLines = Array.from(
    { length: 40_000 },
    (_, i) => `line-${i + 1} ${"x".repeat(60)}`,
  ).join("\n");
  assert.ok(Buffer.byteLength(bigLines) > 2 * 1024 * 1024);
  writeFileSync(join(dir, "big.txt"), bigLines);

  const tools = fullTools(core, ctrl);
  const slice = await tools.read.call({
    path: "big.txt",
    offset: 39_995,
    limit: 3,
  });
  const lines = slice.text.split("\n");
  assert.equal(lines.length, 3);
  assert.match(lines[0], /^line-39995 /);
  assert.match(lines[2], /^line-39997 /);
  assert.equal(slice.nextOffset, 39_998);

  const tail = await tools.read.call({
    path: "big.txt",
    offset: 39_999,
    limit: 5,
  });
  assert.equal(tail.nextOffset, null);
  assert.match(tail.text, /^line-39999 /);
  assert.match(tail.text, /line-40000 /);
});

test("read returns image content and runPi forwards it as a multimodal block", async (t) => {
  const { core, home } = fixture(t);
  const ctrl = new AbortController();
  t.after(() => ctrl.abort());
  const dir = join(home, "workspace");
  writeFileSync(join(dir, "pixel.png"), PNG_1X1);

  const tools = fullTools(core, ctrl);
  const image = await tools.read.call({ path: "pixel.png" });
  assert.equal(image.type, "image");
  assert.equal(image.mimeType, "image/png");
  assert.equal(typeof image.data, "string");
  assert.ok(image.data.length > 0);

  const seenToolResults: any[] = [];
  let turn = 0;
  const originalPiModel = core.runtime.piModel.bind(core.runtime);
  const basePi = originalPiModel(testModel);
  const visionModel = { ...basePi.model, input: ["text", "image"] as const };
  const fakeModels = Object.create(basePi.models);
  fakeModels.getModel = () => visionModel;
  fakeModels.streamSimple = (_model: any, input: any) => {
      const stream = createAssistantMessageEventStream();
      turn++;
      queueMicrotask(() => {
        if (turn === 1) {
          const message = {
            role: "assistant" as const,
            content: [
              {
                type: "toolCall" as const,
                id: "call_1",
                name: "read",
                arguments: { path: "pixel.png" },
              },
            ],
            api: visionModel.api,
            provider: visionModel.provider,
            model: visionModel.id,
            usage: {
              input: 10,
              output: 10,
              cacheRead: 0,
              cacheWrite: 0,
              totalTokens: 20,
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
            },
            stopReason: "toolUse" as const,
            timestamp: Date.now(),
          };
          stream.push({ type: "start", partial: message });
          stream.push({ type: "done", reason: "toolUse", message });
        } else {
          for (const msg of input.messages) {
            if (msg.role === "toolResult") seenToolResults.push(msg);
          }
          const message = {
            role: "assistant" as const,
            content: [{ type: "text" as const, text: "saw image" }],
            api: visionModel.api,
            provider: visionModel.provider,
            model: visionModel.id,
            usage: {
              input: 10,
              output: 5,
              cacheRead: 0,
              cacheWrite: 0,
              totalTokens: 15,
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
            },
            stopReason: "stop" as const,
            timestamp: Date.now(),
          };
          stream.push({ type: "start", partial: message });
          stream.push({ type: "text_delta", contentIndex: 0, delta: "saw image", partial: message });
          stream.push({ type: "done", reason: "stop", message });
        }
      });
      return stream;
    };
  fakeModels.completeSimple = async () => {
    throw new Error("unexpected completeSimple");
  };

  const originalKey = core.runtime.key.bind(core.runtime);
  core.runtime.piModel = () => ({
    models: fakeModels as any,
    model: visionModel as any,
    name: "test",
    levels: [],
  });
  core.runtime.key = () => "sk-test";
  t.after(() => {
    core.runtime.piModel = originalPiModel;
    core.runtime.key = originalKey;
  });

  let streamed = "";
  const reply = await runPi(core.runtime, {
    runId: uid(),
    backend: testModel,
    input: "inspect pixel.png",
    context: {
      source: "user",
      now: new Date().toISOString(),
      timezone: "UTC",
      history: [],
    },
    tools,
    signal: ctrl.signal,
    delta: (text) => {
      streamed += text;
    },
    progress: () => {},
    permission: async () => true,
  });
  assert.equal(reply, "saw image");
  assert.equal(streamed, "saw image");
  assert.equal(seenToolResults.length, 1);
  assert.ok(
    seenToolResults[0].content.some(
      (block: any) => block.type === "image" && block.mimeType === "image/png",
    ),
    `expected image content block, got ${JSON.stringify(seenToolResults[0].content)}`,
  );
});

test("edit applies multiple non-overlapping replacements in one call and returns diff", async (t) => {
  const { core, home } = fixture(t);
  const ctrl = new AbortController();
  t.after(() => ctrl.abort());
  const dir = join(home, "workspace");
  const file = join(dir, "multi.txt");
  writeFileSync(file, "alpha\nbeta\ngamma\ndelta\n");

  const tools = fullTools(core, ctrl);
  const result = await tools.edit.call({
    path: "multi.txt",
    edits: [
      { oldText: "alpha", newText: "ALPHA" },
      { oldText: "delta", newText: "DELTA" },
    ],
  });
  assert.equal(result.ok, true);
  assert.match(result.diff, /-.*alpha/);
  assert.match(result.diff, /\+.*ALPHA/);
  assert.equal(readFileSync(file, "utf8"), "ALPHA\nbeta\ngamma\nDELTA\n");

  await assert.rejects(
    tools.edit.call({
      path: "multi.txt",
      edits: [
        { oldText: "ALPHA\nbeta", newText: "x" },
        { oldText: "beta\ngamma", newText: "y" },
      ],
    }),
  );
});

test("foreground shell reports output, exit code and timeout", async (t) => {
  const { core } = fixture(t);
  const ctrl = new AbortController();
  t.after(() => ctrl.abort());
  const tools = fullTools(core, ctrl);

  const windows = process.platform === "win32";
  const shell = windows ? tools.powershell : tools.bash;
  const ok = await shell.call({ command: windows ? "[Console]::Write('hello pi')" : "printf 'hello pi'" });
  assert.equal(ok.status, "completed");
  assert.equal(ok.exitCode, 0);
  assert.equal(ok.output, "hello pi");
  assert.equal(ok.truncated, false);

  const failed = await shell.call({ command: "echo oops; exit 3" });
  assert.equal(failed.status, "failed");
  assert.equal(failed.exitCode, 3);
  assert.equal(failed.output.trim(), "oops");

  await assert.rejects(
    shell.call({ command: windows ? "Start-Sleep 5" : "sleep 5", timeout: 1 }),
    /timed out/i,
  );
});
