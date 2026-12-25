import assert from "node:assert/strict";
import { test } from "node:test";
import { resolve } from "node:path";
import { writeFileSync } from "node:fs";
import { fixture, idle, input } from "./fixture.ts";
import { backend, reply, type Payload } from "./chatStream.ts";
import type { Suo } from "../packages/core/index.ts";
import { chatTimeline } from "../apps/web/src/chat/chatTimeline.ts";

function connect(core: Suo, mode = "resume") {
  for (const name of ["codex", "claude"])
    core.runtime.adapters[name] = [
      process.execPath,
      resolve("tests/session-agent.mjs"),
      mode,
    ];
}
async function turn(core: Suo, assistant: string, text: string) {
  core.conversations.change("main", { backend: assistant });
  const { messageId } = core.conversations.send("main", input(text));
  await core.turn(core.s.msg(messageId));
  const answer = core.s.messages("main").at(-1)!;
  assert.equal(core.s.msg(messageId).status, "done", answer.text);
  return answer;
}

test("same assistant resumes across restart while switching assistants rebuilds cleanly from visible history", async (context) => {
  const { core, restart } = fixture(context);
  connect(core);
  core.runtime.setKey("opencode-go", "fixture");
  const requests: Payload[] = [];
  const original = globalThis.fetch;
  context.after(() => {
    globalThis.fetch = original;
  });
  globalThis.fetch = async (url, init) => {
    requests.push((await new Request(url, init).json()) as Payload);
    return reply("收到");
  };
  await turn(core, backend, "标签甲");
  const reopened = await restart();
  connect(reopened);
  await turn(reopened, backend, "标签乙");
  assert.equal(
    requests[1].messages[1].content,
    requests[0].messages[1].content,
  );
  // Corrupting local Pi sqlite falls back to full visible history.
  const local = reopened.s
    .all("runtimeSession")
    .find((item) => item.backend === backend)!;
  writeFileSync(
    resolve(reopened.s.home, "runtime-sessions", local.folder, "pi.sqlite"),
    "corrupt",
  );
  await turn(reopened, backend, "标签丙");
  assert.match(requests[2].messages[1].content, /标签甲/);
  assert.ok(requests[2].messages.some((row) => row.content.endsWith("标签丙")));

  // Switching from Pi to ACP discards the old Pi session and starts cleanly with full history.
  const firstAcp = JSON.parse((await turn(reopened, "codex", "标签丁")).text);
  assert.equal(reopened.s.all("runtimeSession").length, 1);
  assert.equal(reopened.s.all("runtimeSession")[0].backend, "codex");
  assert.ok(firstAcp.history);
  assert.deepEqual(firstAcp.labels, ["标签甲", "标签乙", "标签丙", "标签丁"]);

  reopened.conversations.change("main", { permission: "ask" });
  const changed = JSON.parse((await turn(reopened, "codex", "继续")).text);
  assert.equal(changed.sessionId, firstAcp.sessionId);
  assert.equal(changed.history, false);
  reopened.conversations.change("main", { permission: "full" });
  const next = JSON.parse((await turn(reopened, "codex", "继续")).text);
  assert.equal(next.sessionId, firstAcp.sessionId);
  assert.equal(next.history, false);

  // Switching to another ACP assistant discards the previous ACP session and starts fresh.
  const other = JSON.parse((await turn(reopened, "claude", "继续")).text);
  assert.notEqual(other.sessionId, firstAcp.sessionId);
  assert.equal(reopened.s.all("runtimeSession").length, 1);
  assert.equal(reopened.s.all("runtimeSession")[0].backend, "claude");
  assert.ok(other.history);

  // Switching back from ACP to Pi starts a clean Pi session with visible history.
  await turn(reopened, backend, "回到内置");
  assert.equal(reopened.s.all("runtimeSession").length, 1);
  assert.equal(reopened.s.all("runtimeSession")[0].backend, backend);
  assert.ok(requests.at(-1)!.messages.some((row) => row.content.endsWith("回到内置")));
});

test("ACP confirmation consumes handoff even when the agent returns no text", async (context) => {
  const { core } = fixture(context);
  connect(core);
  await turn(core, "codex", "标签甲");
  core.conversations.change("main", { backend: "claude" });
  const { messageId } = core.conversations.send("main", input("已接收无正文"));
  await core.turn(core.s.msg(messageId));
  assert.equal(core.s.msg(messageId).status, "failed");
  const runId = core.s.messages("main").at(-1)!.meta.runId;
  assert.equal(core.s.need(runId).delivery, "accepted");
  const next = JSON.parse((await turn(core, "claude", "继续")).text);
  assert.equal(next.history, false);
});

for (const mode of ["load", "expired"])
  test(`ACP ${mode} handles replay and fallback without duplicate replies after restart`, async (context) => {
    const { core, restart } = fixture(context);
    connect(core, mode);
    const first = JSON.parse((await turn(core, "codex", "标签甲")).text);
    const reopened = await restart();
    connect(reopened, mode);
    const second = await turn(reopened, "codex", "标签乙");
    const next = JSON.parse(second.text);
    assert.equal(next.sessionId === first.sessionId, mode === "load");
    assert.ok(next.methods.includes("session/load"));
    assert.equal(next.history, mode === "expired");
    const anchor = reopened.s.messages("main")[1];
    await reopened.conversations.rewind("main", {
      clientMessageId: input("").clientMessageId,
      messageId: anchor.id,
      lastMessageId: second.id,
      mode: "rewind",
    });
    const after = JSON.parse((await turn(reopened, "codex", "标签丙")).text);
    assert.notEqual(after.sessionId, next.sessionId);
    assert.ok(!after.labels.includes("标签乙"));
  });

test("ACP groups chunks by message and preserves paragraphs within each reply", async (context) => {
  const { core } = fixture(context);
  connect(core);
  await turn(core, "codex", "分段汇报");
  assert.deepEqual(
    chatTimeline(core.s.messages("main")).map((row) => row.text),
    ["分段汇报", "先查资料。\n\n保留段落。", "完成。"],
  );
});

test("ACP keeps a persistent process across turns and supports mid-turn steer via session/cancel", async (context) => {
  const { core } = fixture(context);
  connect(core);
  const first = JSON.parse((await turn(core, "codex", "标签甲")).text);
  const second = JSON.parse((await turn(core, "codex", "标签乙")).text);
  assert.equal(second.pid, first.pid);
  assert.equal(second.sessionId, first.sessionId);
  assert.deepEqual(
    second.methods.filter((m: string) => m === "initialize"),
    ["initialize"],
  );
  assert.deepEqual(
    second.methods.filter((m: string) => m === "session/new"),
    ["session/new"],
  );

  const deltaSeen = Promise.withResolvers<void>();
  core.s.events.on("delta", ({ delta }: { delta: string }) => {
    if (delta.includes("前半段")) deltaSeen.resolve();
  });
  const active = core.submit("main", input("等待插话"), "web");
  await deltaSeen.promise;
  const steered = core.submit("main", input("改用表格"), "web");
  assert.equal(steered.delivery, "steering");
  await idle(core);
  assert.equal(core.s.msg(active.messageId).status, "done");
  assert.equal(core.s.msg(steered.messageId).status, "done");
  const answer = core.s.messages("main").at(-1)!.text;
  assert.ok(answer.startsWith("前半段\n\n"));
  const payload = JSON.parse(answer.slice("前半段\n\n".length));
  assert.deepEqual(
    chatTimeline(core.s.messages("main"))
      .slice(-4)
      .map((row) => row.text),
    ["等待插话", "前半段", "改用表格", JSON.stringify(payload)],
  );
  assert.equal(payload.pid, first.pid);
  assert.equal(payload.sessionId, first.sessionId);
  assert.equal(payload.prompt, "改用表格");
  assert.ok(payload.methods.includes("session/cancel"));
});
