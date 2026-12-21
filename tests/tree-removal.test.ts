import test from "node:test";
import assert from "node:assert/strict";
import { action } from "../packages/core/commands.ts";
import { registry } from "../packages/tools/index.ts";
import { uid } from "../packages/storage/index.ts";
import { fixture, idle, input } from "./fixture.ts";
import type { Suo } from "../packages/core/index.ts";
import type { Item } from "../packages/contracts/index.ts";

const single = { on: "message.received", root: { type: "nothing" } };
const remove = (core: Suo, row: Item) =>
  action(core, "main", "rule.delete", {
    id: row.id,
    expectedRevision: row.revision,
  });
const ref = (row: Item) => ({ id: row.id, revision: row.revision });

test("deleting a root subtree and a one-node rule preserves siblings, execution history and fallback after restart", async (t) => {
  const { core, restart } = fixture(t);
  const branch = core.tree.save("main", "报销", {
    ...single,
    parent: "root",
    root: {
      type: "sequence",
      children: [
        {
          type: "condition",
          path: "event.text",
          op: "contains",
          value: "报销",
        },
        {
          type: "cooldown",
          seconds: 10,
          children: [{ type: "message", template: "留好发票" }],
        },
      ],
    },
  });
  const leaf = core.tree.save("main", "临时探测", single);
  const other = core.tree.save("main", "报销", {
    ...single,
    root: { type: "message", template: "后续提醒" },
  });
  core.submit("main", input("报销"), "web");
  await idle(core);
  assert.equal(core.s.messages("main").at(-1)?.text, "留好发票");
  assert.ok(core.s.all("ruleCooldown").length);
  await remove(core, core.s.need(branch.id));
  await remove(core, leaf);
  const next = await restart();
  assert.deepEqual(
    next.tree.visibleRules("main").map((row) => row.id),
    [other.id],
  );
  assert.equal(next.s.all("ruleCooldown").length, 0);
  assert.ok(
    next.s
      .all("execution")
      .some((row) => row.ruleId === branch.id && row.status === "completed"),
  );
  assert.ok(next.s.all("ruleVersion").some((row) => row.ruleId === leaf.id));
  await assert.rejects(
    action(next, "main", "rule.save", {
      id: leaf.id,
      expectedRevision: leaf.revision,
      title: leaf.title,
      spec: single,
    }),
  );
  next.submit("main", input("报销"), "web");
  await idle(next);
  assert.equal(next.s.messages("main").at(-1)?.text, "后续提醒");
});

test("deletion requires the current revision and protects built-ins and other records", async (t) => {
  const { core } = fixture(t);
  const row = core.tree.save("main", "测试", single);
  for (const id of ["root", "dispatch", "owner_message", "main", row.id])
    await assert.rejects(action(core, "main", "rule.delete", { id }));
  const paused = await action(core, "main", "rule.disable", { id: row.id });
  await assert.rejects(remove(core, row), /已变更/);
  assert.ok(core.s.need(row.id));
  await remove(core, paused);
  assert.equal(core.s.get(row.id), undefined);
  assert.equal(core.tree.decide("event", single.on, "main", {}).route, "agent");
});

test("agent removal requires approval for that version of a local rule and rejects protected scopes", async (t) => {
  const { core } = fixture(t);
  const tools = registry(core, "main", uid(), AbortSignal.timeout(10000));
  const peer = core.chats.new({ title: "另一个聊天" });
  const scope = { conversationId: "main" };
  for (const spec of [
    single,
    { ...single, scope: { conversationId: peer.id } },
    { on: "read", phase: "before_action", scope, root: { type: "ask" } },
  ]) {
    const protectedRule = core.tree.save("main", "保护规则", spec);
    await assert.rejects(tools.tree_remove.call(ref(protectedRule)));
  }
  assert.equal(core.s.all("approval").length, 0);
  const local = await tools.tree_evolve.call({
    title: "临时检查",
    definition: single,
  });
  function respond(allow: boolean) {
    const [approval] = core.s.byStatus("approval", "pending");
    assert.match(approval.title, /临时检查/);
    return core.decide(approval.id, allow, approval.hash, approval.revision);
  }
  const denied = tools.tree_remove.call(ref(local));
  await respond(false);
  await assert.rejects(denied, /[Aa]uthoriz/);
  const stale = tools.tree_remove.call(ref(local));
  const changed = core.tree.save(
    "main",
    local.title,
    { ...single, scope, parent: "root" },
    local.id,
    local.revision,
  );
  await respond(true);
  await assert.rejects(stale, /已变更/);
  const allowed = tools.tree_remove.call(ref(changed));
  await respond(true);
  await allowed;
  assert.equal(core.s.get(changed.id), undefined);
  assert.equal(core.s.all("rule").length, 3);
});

test("a running branch finishes its remaining steps before the owner removes it", async (t) => {
  const { core } = fixture(t);
  const rule = core.tree.save("main", "带回执的分支", {
    parent: "root",
    on: "message.received",
    root: {
      type: "sequence",
      children: [{ type: "agent" }, { type: "message", template: "已结束" }],
    },
  });
  const controller = new AbortController();
  await core.fire("main", { kind: "message.received", text: "开始" }, "event", {
    fallback: core.s.prefs()["agent.default"],
    signal: controller.signal,
    run: async () => {
      await assert.rejects(remove(core, core.s.need(rule.id)), /正在执行/);
    },
  });
  assert.equal(core.s.messages("main").at(-1)?.text, "已结束");
  await remove(core, core.s.need(rule.id));
  assert.equal(core.s.get(rule.id), undefined);
});
