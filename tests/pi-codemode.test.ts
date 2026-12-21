import test from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import { testModel } from "./assistant.ts";
import { fixture } from "./fixture.ts";
import { registry } from "../packages/tools/index.ts";
import { runPi } from "../packages/runtimes/pi.ts";
import { uid } from "../packages/storage/index.ts";

test("Pi native codemode runs >6 concurrent Suo tool calls and routes through approvals/audit", async (t) => {
  const { core, home } = fixture(t);
  const ctrl = new AbortController();
  t.after(() => ctrl.abort());
  const dir = join(home, "workspace");
  for (let i = 1; i <= 8; i++) {
    writeFileSync(join(dir, `f${i}.txt`), String(i * 10));
  }
  core.chats.change("main", { permission: "full" });
  core.tree.save("main", "禁止创建文件", {
    phase: "before_action",
    on: "artifact_create",
    root: { type: "stop" },
  });
  const tools = registry(core, "main", uid(), ctrl.signal);

  const seenResults: string[] = [];
  let turn = 0;
  const originalPiModel = core.runtime.piModel.bind(core.runtime);
  const originalKey = core.runtime.key.bind(core.runtime);
  const basePi = originalPiModel(testModel);
  const fakeModels = Object.create(basePi.models);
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
              id: "call_cm",
              name: "codemode",
              arguments: {
                code: `
                  const values = await Promise.all(
                    [1,2,3,4,5,6,7,8].map(async i => Number((await tools.read({ path: "f" + i + ".txt" })).text))
                  );
                  let blocked = false;
                  try {
                    await tools.artifact_create({ title: "nope.txt", content: "x" });
                  } catch (e) {
                    blocked = /阻止/.test(String(e));
                  }
                  return { sum: values.reduce((a, b) => a + b, 0), blocked };
                `,
              },
            },
          ],
          api: basePi.model.api,
          provider: basePi.model.provider,
          model: basePi.model.id,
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
          if (msg.role === "toolResult") {
            seenResults.push(JSON.stringify(msg.content));
          }
        }
        const message = {
          role: "assistant" as const,
          content: [{ type: "text" as const, text: "done" }],
          api: basePi.model.api,
          provider: basePi.model.provider,
          model: basePi.model.id,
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
        stream.push({
          type: "text_delta",
          contentIndex: 0,
          delta: "done",
          partial: message,
        });
        stream.push({ type: "done", reason: "stop", message });
      }
    });
    return stream;
  };
  core.runtime.piModel = () => ({ ...basePi, models: fakeModels as any });
  core.runtime.key = () => "sk-test";
  t.after(() => {
    core.runtime.piModel = originalPiModel;
    core.runtime.key = originalKey;
  });

  const reply = await runPi(core.runtime, {
    runId: uid(),
    backend: testModel,
    input: "sum files",
    context: {
      source: "user",
      now: new Date().toISOString(),
      timezone: "UTC",
      history: [],
    },
    tools,
    codemode: true,
    signal: ctrl.signal,
    delta: () => {},
    progress: () => {},
    permission: async () => true,
  });

  assert.equal(reply, "done");
  assert.equal(seenResults.length, 1);
  assert.match(seenResults[0], /360/);
  assert.match(seenResults[0], /\\?"blocked\\?":\s*true/);
  assert.equal(
    core.s.all("operation").filter((op) => op.title === "read").length,
    8,
  );
  assert.equal(core.s.all("file").length, 0);
});
