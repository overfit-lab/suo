import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { approvalList } from "../apps/server/qq-approvals.ts";
import { action, slash } from "../packages/core/commands.ts";
import type { Suo } from "../packages/core/index.ts";
import { uid } from "../packages/storage/index.ts";
import { fixture } from "./fixture.ts";
import { registry } from "./tools.ts";

function tools(core: Suo, conversation = "main") {
  return registry(core, conversation, uid(), AbortSignal.timeout(5000));
}

test("session grants resolve matching requests, survive restart and stay within one chat", async (ctx) => {
  const { core, restart } = fixture(ctx);
  core.conversations.change("main", { permission: "ask" });
  const sibling = core.conversations.new({ title: "另一个聊天" }).id;
  core.conversations.change(sibling, { permission: "ask" });
  const writes = ["first", "second"].map((path) =>
    tools(core).write.call({ path, content: "x" }),
  );
  const other = tools(core, sibling).write.call({
    path: "other",
    content: "x",
  });
  const requests = core.s.byStatus("approval", "pending");
  assert.equal(requests.length, 3);
  const row = requests.find((request) => request.conversationId === "main")!;
  const command = `/approve ${row.id}`;
  const preview = await slash(core, "main", `${command} session`);
  assert.ok("hash" in preview && preview.hash && preview.revision);
  const confirmation = { hash: preview.hash, revision: preview.revision };
  await assert.rejects(
    slash(core, "main", `${command} project`, true, confirmation),
    { statusCode: 409 },
  );
  await slash(core, "main", `${command} session`, true, confirmation);
  await Promise.all(writes);
  const remaining = core.s.byStatus("approval", "pending");
  assert.equal(remaining.length, 1);
  const [peer] = remaining;
  assert.equal(peer.conversationId, sibling);
  await core.decide(peer.id, false, peer.hash, peer.revision);
  await assert.rejects(other);
  const next = await restart();
  await tools(next).write.call({ path: "later", content: "x" });
  const [norm] = next.snapshot().norms;
  assert.equal(norm.conversationId, "main");
  await action(next, "main", "norm.revoke", { id: norm.id });
  const pending = tools(next).write.call({ path: "after", content: "x" });
  const [again] = next.s.byStatus("approval", "pending");
  await next.decide(again.id, false, again.hash, again.revision);
  await assert.rejects(pending);
});

test("a deletion grant covers only the deletion in a mixed command", async (ctx) => {
  const { core } = fixture(ctx);
  core.conversations.change("main", { permission: "ask" });
  const bash = tools(core).bash;
  const initial = bash.call({ command: "rm -f old" });
  const [row] = core.s.byStatus("approval", "pending");
  await core.decide(row.id, true, row.hash, row.revision, { scope: "session" });
  await initial;
  const mixed = bash.call({ command: "rm -f old; echo hello > new" });
  const [remaining] = core.s.byStatus("approval", "pending");
  assert.match(remaining.title, /修改/);
  assert.doesNotMatch(remaining.title, /删除/);
  assert.equal(remaining.details.persistent, false);
  await core.decide(remaining.id, false, remaining.hash, remaining.revision);
  await assert.rejects(mixed);
});

test("credentials require a fresh one-time decision in Auto", async (ctx) => {
  const { core, home } = fixture(ctx);
  writeFileSync(join(home, "workspace", ".env"), "");
  const read = () => tools(core).bash.call({ command: "cat .env" });
  const first = read();
  const [row] = core.s.byStatus("approval", "pending");
  assert.equal(row.details.persistent, false);
  for (const scope of ["session", "project"] as const)
    await assert.rejects(
      core.decide(row.id, true, row.hash, row.revision, { scope }),
      { statusCode: 403 },
    );
  await core.decide(row.id, true, row.hash, row.revision);
  await first;
  assert.deepEqual(core.snapshot().norms, []);
  const second = read();
  const [again] = core.s.byStatus("approval", "pending");
  assert.notEqual(again.id, row.id);
  await core.decide(again.id, false, again.hash, again.revision);
  await assert.rejects(second);
});

test("approval timeout applies to new requests and zero waits for an explicit decision", async (ctx) => {
  const { core } = fixture(ctx);
  const configure = (minutes: string) =>
    action(core, "main", "config", {
      values: { approvalTimeoutMinutes: minutes },
    });
  const request = (type: string, details = {}) =>
    core.approval("main", type, "确认", details);
  await assert.rejects(configure("10081"));
  await assert.rejects(configure("0.5"));
  await configure("3");
  const before = Date.now();
  const timed = request("native");
  assert.ok(
    timed.expires >= before + 180000 && timed.expires <= Date.now() + 180000,
  );
  await configure("0");
  const indefinite = request("native");
  assert.equal(indefinite.expires, null);
  assert.equal(request("mcp").expires, null);
  assert.equal(request("native", { hostKey: {} }).expires, null);
  await configure("");
  const normal = request("native");
  const extended = request("mcp");
  assert.ok(normal.expires < timed.expires && extended.expires > timed.expires);
  await core.poll(extended.expires + 1);
  assert.equal(core.s.need(timed.id).status, "expired");
  assert.match(approvalList(core.s, extended.expires + 1), /待审批 3 项/);
  await core.decide(indefinite.id, true, indefinite.hash, indefinite.revision);
  assert.equal(core.s.need(indefinite.id).status, "approved");
});
