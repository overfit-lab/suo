import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import { action } from "../packages/core/commands.ts";
import { checkpoint, restore } from "../packages/workspaces/snapshots.ts";
import { runPi } from "../packages/runtimes/pi.ts";
import { uid } from "../packages/storage/index.ts";
import { testModel } from "./assistant.ts";
import { fixture } from "./fixture.ts";
import { registry } from "./tools.ts";

async function setupProject(t: TestContext) {
  const { core, home } = fixture(t);
  const directory = realpathSync(mkdtempSync(join(tmpdir(), "suo-ergonomics-")));
  const outside = realpathSync(mkdtempSync(join(tmpdir(), "suo-outside-")));
  const ctrl = new AbortController();
  t.after(() => {
    ctrl.abort();
    rmSync(directory, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  });
  const { id } = await action(core, "main", "project.add", { title: "主项目" });
  await action(core, "main", "project.bind", {
    id,
    confirmed: true,
    directory,
  });
  const chat = core.conversations.new({ projectId: id, backend: testModel }).id;
  const msg = core.s.add(chat, "user", "test", {}, "web");
  const run = core.s.put("run", {
    conversationId: chat,
    messageId: msg.id,
    status: "running",
  });
  const tools = () =>
    registry(
      core,
      chat,
      run.id,
      AbortSignal.any([ctrl.signal, AbortSignal.timeout(8000)]),
    );
  const decide = (allow: boolean) => {
    const list = core.s.byStatus("approval", "pending");
    assert.equal(list.length, 1);
    const [row] = list;
    return core.decide(row.id, allow, row.hash, row.revision);
  };
  return { core, home, directory, outside, projectId: id, chat, run, tools, decide, ctrl };
}

test("auto mode asks owner for outside-workspace writes including other project directories", async (t) => {
  const { core, outside, tools, decide } = await setupProject(t);
  const r = tools();
  const target = join(outside, "note.txt");

  // Denied write does not modify outside file
  const denied = r.write.call({ path: target, content: "nope" });
  await decide(false);
  await assert.rejects(denied, { statusCode: 403 });
  assert.equal(existsSync(target), false);

  // Approved write succeeds through both policy and host layers
  const approved = r.write.call({ path: target, content: "hello outside" });
  await decide(true);
  const res = await approved;
  assert.equal(res.ok, true);
  assert.equal(readFileSync(target, "utf8"), "hello outside");

  // Writing into another registered project also asks for approval instead of auto-denying
  const otherDir = realpathSync(mkdtempSync(join(tmpdir(), "suo-cross-")));
  t.after(() => rmSync(otherDir, { recursive: true, force: true }));
  const otherChat = core.conversations.new({ title: "其他" }).id;
  const { id: otherId } = await action(core, otherChat, "project.add", { title: "其他" });
  await action(core, otherChat, "project.bind", { id: otherId, confirmed: true, directory: otherDir });
  const crossTarget = join(otherDir, "shared.txt");
  const crossApproved = r.write.call({ path: crossTarget, content: "ok" });
  await decide(true);
  assert.equal((await crossApproved).ok, true);
  assert.equal(readFileSync(crossTarget, "utf8"), "ok");
});

test("large files in workspace work seamlessly with Shadow Git checkpoints, bash writes and removal", async (t) => {
  const { core, directory, projectId, chat, tools, decide } = await setupProject(t);
  const bigFile = join(directory, "huge.bin");
  const size = 10 * 1024 * 1024;
  writeFileSync(bigFile, Buffer.alloc(size, 65));

  // Explicit checkpoint succeeds with large files via Shadow Git
  const project = core.s.need(projectId, "project");
  const snap = await checkpoint(core.s, chat, project);
  assert.ok(typeof snap.tree === "string" && snap.tree.length === 40);

  // Bash write succeeds without snapshot warnings or size failures
  const r = tools();
  const created = await r.bash.call({ command: "echo ok > small.txt" });
  assert.equal(created.exitCode, 0);
  assert.equal(readFileSync(join(directory, "small.txt"), "utf8"), "ok\n");

  // Removing the large file via bash works after approval and snapshot restore brings it back
  const removal = r.bash.call({ command: "rm huge.bin" });
  await decide(true);
  const removed = await removal;
  assert.equal(removed.exitCode, 0);
  assert.equal(existsSync(bigFile), false);

  const restored = await restore(core.s, snap);
  assert.equal(restored.count, 2);
  assert.equal(readFileSync(bigFile).length, size);
  assert.equal(existsSync(join(directory, "small.txt")), false);
});

test("path errors distinguish non-existent (404) from symlink and protected paths (403)", async (t) => {
  const { home, directory, outside, tools } = await setupProject(t);
  const r = tools();
  const outsideFile = join(outside, "target.txt");
  writeFileSync(outsideFile, "secret");
  symlinkSync(outsideFile, join(directory, "escape.txt"));

  await assert.rejects(
    r.ls.call({ path: "does-not-exist" }),
    (err: any) => err.statusCode === 404 && /does not exist/i.test(err.message),
  );
  await assert.rejects(
    r.read.call({ path: "escape.txt" }),
    (err: any) => err.statusCode === 403 && /symbolic link/i.test(err.message),
  );
  await assert.rejects(
    r.ls.call({ path: home }),
    (err: any) => err.statusCode === 403 && /private assistant data/i.test(err.message),
  );
});

test("delegate drops incompatible inherited effort and fails fast on explicit invalid model or effort", async (t) => {
  const { core, chat, tools } = await setupProject(t);
  core.s.patch(chat, { effort: "xhigh" });
  const originalPiModel = core.runtime.piModel.bind(core.runtime);
  const base = originalPiModel(testModel);
  core.runtime.piModel = (backend: string) => {
    if (backend === testModel) return { ...base, levels: ["low", "medium"] };
    return originalPiModel(backend);
  };
  t.after(() => {
    core.runtime.piModel = originalPiModel;
  });

  const r = tools();
  // Default delegate drops incompatible inherited effort ("xhigh") instead of failing
  const started = await r.delegate.call({ task: "check status" });
  assert.equal(started.status, "queued");
  assert.equal(core.s.need(started.id, "run").effort, undefined);

  // Explicit unsupported effort fails fast with supported levels
  await assert.rejects(
    r.delegate.call({ task: "check status", effort: "xhigh" }),
    /supported levels: low, medium/i,
  );

  // Explicit unregistered model fails fast with actionable message
  await assert.rejects(
    r.delegate.call({ task: "check status", model: "nonexistent-model-xyz" }),
    /not registered.*omit model/i,
  );
});

test("runPi passes large read output through pi-durable without 16KB outer truncation and preserves continuation diagnostics", async (t) => {
  const { core, directory, tools, ctrl } = await setupProject(t);
  // Create a ~24KB file (> 16KB old resultLimit, < 50KB pi-durable limit) with 500 lines
  const content = Array.from(
    { length: 500 },
    (_, i) => `line-${i + 1} ${"a".repeat(40)}`,
  ).join("\n");
  writeFileSync(join(directory, "medium.txt"), content);

  const seenToolResults: any[] = [];
  let turn = 0;
  const originalPiModel = core.runtime.piModel.bind(core.runtime);
  const originalKey = core.runtime.key.bind(core.runtime);
  const basePi = originalPiModel(testModel);
  const fakeModels = Object.create(basePi.models);
  fakeModels.getModel = () => basePi.model;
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
              id: "call_read_1",
              name: "read",
              arguments: { path: "medium.txt", offset: 1, limit: 400 },
            },
          ],
          api: basePi.model.api,
          provider: basePi.model.provider,
          model: basePi.model.id,
          usage: { input: 10, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 20, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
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
          content: [{ type: "text" as const, text: "done" }],
          api: basePi.model.api,
          provider: basePi.model.provider,
          model: basePi.model.id,
          usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
          stopReason: "stop" as const,
          timestamp: Date.now(),
        };
        stream.push({ type: "start", partial: message });
        stream.push({ type: "text_delta", contentIndex: 0, delta: "done", partial: message });
        stream.push({ type: "done", reason: "stop", message });
      }
    });
    return stream;
  };
  fakeModels.completeSimple = async () => {
    throw new Error("unexpected completeSimple");
  };
  core.runtime.piModel = () => ({ models: fakeModels as any, model: basePi.model, name: "test", levels: [] });
  core.runtime.key = () => "sk-test";
  t.after(() => {
    core.runtime.piModel = originalPiModel;
    core.runtime.key = originalKey;
  });

  const reply = await runPi(core.runtime, {
    runId: uid(),
    backend: testModel,
    input: "read medium.txt",
    context: { source: "user", now: new Date().toISOString(), timezone: "UTC", history: [] },
    tools: tools(),
    signal: ctrl.signal,
    delta: () => {},
    progress: () => {},
    permission: async () => true,
  });
  assert.equal(reply, "done");
  assert.equal(seenToolResults.length, 1);
  const fullText = seenToolResults[0].content
    .filter((b: any) => b.type === "text")
    .map((b: any) => b.text)
    .join("\n");
  assert.doesNotMatch(fullText, /Result truncated; narrow the query/);
  assert.match(fullText, /line-400 /);
  assert.match(fullText, /Use offset=401 to continue\./);
});
