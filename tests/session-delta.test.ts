import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixture, input } from "./fixture.ts";
import { backend, reply, type Payload } from "./chatStream.ts";
import { action } from "../packages/core/commands.ts";
import type { Suo } from "../packages/core/index.ts";

function put(root: string, path: string, text: string) {
  const target = join(root, path);
  mkdirSync(join(target, ".."), { recursive: true });
  writeFileSync(target, text);
}

function setupPi(ctx: TestContext) {
  const env = fixture(ctx);
  env.core.runtime.setKey("opencode-go", "fixture");
  env.core.s.patch("main", { backend });
  const requests: Payload[] = [];
  const original = globalThis.fetch;
  ctx.after(() => {
    globalThis.fetch = original;
  });
  let handler: (body: Payload) => Response | Promise<Response> = () =>
    reply("收到");
  globalThis.fetch = async (url, init) => {
    const body = (await new Request(url, init).json()) as Payload;
    if (!body.tools?.length) return reply("会话摘要");
    requests.push(body);
    return handler(body);
  };
  const setHandler = (
    next: (body: Payload) => Response | Promise<Response>,
  ) => {
    handler = next;
  };
  const send = async (core: Suo, text: string) => {
    const { messageId } = core.conversations.send("main", input(text));
    await core.turn(core.s.msg(messageId));
    assert.equal(
      core.s.msg(messageId).status,
      "done",
      core.s.messages("main").at(-1)?.text,
    );
    return requests.at(-1)!.messages.at(-1)!.content;
  };
  return { ...env, requests, send, setHandler };
}

test("Pi session omits unchanged skills, guide, and memories across turns and restarts, and sends memory diffs", async (ctx) => {
  const { core, home, restart, send } = setupPi(ctx);
  const workspace = join(home, "workspace");
  put(home, "AGENTS.md", "全局用户规范-ALPHA");
  put(workspace, "AGENTS.md", "工作区指南-BETA");
  put(
    workspace,
    ".agents/skills/demo/SKILL.md",
    "---\nname: demo-skill\ndescription: 演示技能-GAMMA\n---\nbody",
  );
  core.memory.add("main", { key: "m1", content: "记忆一-DELTA" });
  core.memory.add("main", { key: "m2", content: "记忆二-EPSILON" });
  core.memory.add("main", { key: "m3", content: "记忆三-ZETA" });

  // Turn 1: fresh session delivers full tracked context.
  const firstPrompt = await send(core, "第一轮提问");
  assert.match(firstPrompt, /全局用户规范-ALPHA/);
  assert.match(firstPrompt, /工作区指南-BETA/);
  assert.match(firstPrompt, /演示技能-GAMMA/);
  assert.match(firstPrompt, /记忆一-DELTA/);
  assert.match(firstPrompt, /记忆二-EPSILON/);
  assert.match(firstPrompt, /记忆三-ZETA/);
  const firstSessionId = core.s.all("runtimeSession")[0].sessionId;

  // Turn 2: unchanged session omits all tracked sections.
  const secondPrompt = await send(core, "第二轮提问");
  assert.equal(core.s.all("runtimeSession")[0].sessionId, firstSessionId);
  assert.doesNotMatch(secondPrompt, /全局用户规范-ALPHA/);
  assert.doesNotMatch(secondPrompt, /工作区指南-BETA/);
  assert.doesNotMatch(secondPrompt, /演示技能-GAMMA/);
  assert.doesNotMatch(secondPrompt, /记忆一-DELTA/);
  assert.match(secondPrompt, /第二轮提问/);

  // Turn 3 after restart: persisted delivered fingerprints still prevent duplication.
  const reopened = await restart();
  reopened.runtime.setKey("opencode-go", "fixture");
  const thirdPrompt = await send(reopened, "重启后提问");
  assert.equal(reopened.s.all("runtimeSession")[0].sessionId, firstSessionId);
  assert.doesNotMatch(thirdPrompt, /全局用户规范-ALPHA/);
  assert.doesNotMatch(thirdPrompt, /工作区指南-BETA/);
  assert.doesNotMatch(thirdPrompt, /演示技能-GAMMA/);
  assert.doesNotMatch(thirdPrompt, /记忆一-DELTA/);

  // Turn 4: adding one memory sends only a line-level Added diff, not existing memories.
  reopened.memory.add("main", { key: "m4", content: "记忆四-ETA" });
  const fourthPrompt = await send(reopened, "新增一条记忆后");
  assert.equal(reopened.s.all("runtimeSession")[0].sessionId, firstSessionId);
  assert.match(fourthPrompt, /Added:/);
  assert.match(fourthPrompt, /记忆四-ETA/);
  assert.doesNotMatch(fourthPrompt, /记忆一-DELTA/);
  assert.doesNotMatch(fourthPrompt, /记忆二-EPSILON/);

  // Turn 5: removing workspace guide sends cleared notice without breaking the session.
  rmSync(join(workspace, "AGENTS.md"));
  const fifthPrompt = await send(reopened, "删除工作区指南后");
  assert.equal(reopened.s.all("runtimeSession")[0].sessionId, firstSessionId);
  assert.match(fifthPrompt, /Workspace guide cleared/);
  assert.doesNotMatch(fifthPrompt, /记忆四-ETA/);

  // Turn 6: once cleared notice is acknowledged, subsequent turns stay quiet again.
  const sixthPrompt = await send(reopened, "再次提问");
  assert.doesNotMatch(sixthPrompt, /Workspace guide cleared/);
  assert.doesNotMatch(sixthPrompt, /记忆四-ETA/);
});

test("manual Pi compaction clears delivered context so the next turn re-injects it", async (ctx) => {
  const { core, home, send } = setupPi(ctx);
  const workspace = join(home, "workspace");
  put(workspace, "AGENTS.md", "压缩后需恢复的指南");
  core.memory.add("main", { key: "k1", content: "压缩后需恢复的记忆" });
  for (let i = 0; i < 16; i++)
    core.s.add(
      "main",
      i % 2 ? "assistant" : "user",
      ("padding " + i + " ").repeat(520),
    );

  const turn1 = await send(core, "初始");
  assert.match(turn1, /压缩后需恢复的指南/);
  assert.match(turn1, /压缩后需恢复的记忆/);
  const turn2 = await send(core, "未变");
  assert.doesNotMatch(turn2, /压缩后需恢复的指南/);
  assert.doesNotMatch(turn2, /压缩后需恢复的记忆/);

  await action(core, "main", "conversation.compact");
  const afterManual = await send(core, "手动压缩后");
  assert.match(afterManual, /压缩后需恢复的指南/);
  assert.match(afterManual, /压缩后需恢复的记忆/);
  const quietAgain = await send(core, "恢复静默");
  assert.doesNotMatch(quietAgain, /压缩后需恢复的指南/);
});

test("automatic Pi compaction clears delivered context so the next turn re-injects it", async (ctx) => {
  const { core, home, send, setHandler } = setupPi(ctx);
  const workspace = join(home, "workspace");
  put(workspace, "AGENTS.md", "自动压缩后需恢复的指南");
  core.memory.add("main", { key: "k1", content: "自动压缩后需恢复的记忆" });
  for (let i = 0; i < 18; i++)
    core.s.add(
      "main",
      i % 2 ? "assistant" : "user",
      ("material " + i + " ").repeat(560),
    );

  const window = core.runtime.piModel(backend).model.contextWindow;
  setHandler(() => reply("接近窗口上限", window - 500));
  const turn1 = await send(core, "初始并接近上限");
  assert.match(turn1, /自动压缩后需恢复的指南/);
  assert.match(turn1, /自动压缩后需恢复的记忆/);

  // Turn 2 triggers Pi automatic compaction and clears delivered fingerprints.
  setHandler(() => reply("自动压缩后的回复"));
  await send(core, "触发自动压缩");

  // Turn 3 re-injects the tracked context lost to compaction.
  const afterAuto = await send(core, "自动压缩后下一轮");
  assert.match(afterAuto, /自动压缩后需恢复的指南/);
  assert.match(afterAuto, /自动压缩后需恢复的记忆/);
});
