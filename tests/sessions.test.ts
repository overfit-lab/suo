import assert from "node:assert/strict";
import { test } from "node:test";
import { resolve } from "node:path";
import { writeFileSync } from "node:fs";
import { fixture, input } from "./fixture.ts";
import { backend, reply, type Payload } from "./chatStream.ts";
import type { Suo } from "../packages/core/index.ts";

function connect(core: Suo, mode = "resume") {
  for (const name of ["codex", "claude"])
    core.runtime.adapters[name] = [
      process.execPath,
      resolve("tests/session-agent.mjs"),
      mode,
    ];
}
async function turn(core: Suo, assistant: string, text: string) {
  core.chats.change("main", { backend: assistant });
  const { messageId } = core.chats.send("main", input(text));
  await core.turn(core.s.msg(messageId));
  const answer = core.s.messages("main").at(-1)!;
  assert.equal(core.s.msg(messageId).status, "done", answer.text);
  return answer;
}

test("Pi and two external assistants share visible history and resume their own sessions after restart", async (context) => {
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
  const first = JSON.parse((await turn(core, "codex", "标签乙")).text);
  assert.deepEqual(first.labels, ["标签甲", "标签乙"]);
  const reopened = await restart();
  connect(reopened);
  await turn(reopened, backend, "标签丙");
  assert.equal(
    requests[1].messages[1].content,
    requests[0].messages[1].content,
  );
  assert.equal(
    requests[1].messages.filter((row) => row.content.endsWith("标签乙")).length,
    1,
  );
  const resumed = JSON.parse((await turn(reopened, "codex", "标签丁")).text);
  assert.equal(resumed.sessionId, first.sessionId);
  assert.deepEqual(resumed.labels, ["标签丙", "标签丁"]);
  const other = JSON.parse((await turn(reopened, "claude", "继续")).text);
  assert.notEqual(other.sessionId, first.sessionId);
  assert.ok(other.history);
  const local = reopened.s
    .all("nativeSession")
    .find((item) => item.backend === backend)!;
  writeFileSync(
    resolve(reopened.s.home, "sessions", local.folder, "pi.sqlite"),
    "corrupt",
  );
  await turn(reopened, backend, "继续");
  assert.match(requests[2].messages[1].content, /标签甲/);
  assert.ok(requests[2].messages.some((row) => row.content.endsWith("标签丁")));
  reopened.chats.change("main", { permission: "ask" });
  const changed = JSON.parse((await turn(reopened, "codex", "继续")).text);
  assert.equal(changed.sessionId, first.sessionId);
  assert.ok(changed.history);
  reopened.chats.change("main", { permission: "full" });
  const next = JSON.parse((await turn(reopened, "codex", "继续")).text);
  assert.equal(next.sessionId, first.sessionId);
  assert.equal(next.history, false);
});

for (const mode of ["load", "expired"])
  test(`ACP ${mode} handles replay and fallback without duplicate replies`, async (context) => {
    const { core } = fixture(context);
    connect(core, mode);
    const first = JSON.parse((await turn(core, "codex", "标签甲")).text);
    const second = await turn(core, "codex", "标签乙");
    const next = JSON.parse(second.text);
    assert.equal(next.sessionId === first.sessionId, mode === "load");
    assert.ok(next.methods.includes("session/load"));
    assert.equal(next.history, mode === "expired");
    const anchor = core.s.messages("main")[1];
    core.chats.rewind("main", {
      clientMessageId: input("").clientMessageId,
      messageId: anchor.id,
      lastMessageId: second.id,
      mode: "rewind",
    });
    const after = JSON.parse((await turn(core, "codex", "标签丙")).text);
    assert.notEqual(after.sessionId, next.sessionId);
    assert.ok(!after.labels.includes("标签乙"));
  });
