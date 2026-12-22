import assert from "node:assert/strict";
import test from "node:test";
import { entries, type Entry } from "../packages/behavior/root.ts";
import { treeCommits } from "../packages/behavior/versions.ts";
import { fixture } from "./fixture.ts";

const ids = (root: Entry, parent: string) =>
  [...entries(root)]
    .find((node) => node.id === parent)!
    .children!.map((child) => child.id);

test("a stored tree gains new built-in nodes on start and drops retired ones", async (t) => {
  const { core, restart } = fixture(t);
  const state = core.s.need("bot_tree", "treeSettings");
  const root = structuredClone(state.root) as Entry;
  const all = [...entries(root)];
  const safety = all.find((node) => node.id === "safety")!;
  safety.children!.push({
    id: "approval_waiting",
    type: "remind",
    enabled: true,
    description: "",
  });
  safety.customStart = 3;
  const dispatch = all.find((node) => node.id === "dispatch")!;
  dispatch.children!.unshift({
    id: "feed_delivery",
    type: "remind",
    enabled: true,
    description: "",
  });
  const plan = all.find((node) => node.id === "context_assembly")!;
  plan.children = plan.children!.filter(
    (node) => node.id !== "plan_context" && node.id !== "wake_context",
  );
  plan.customStart = 1;
  all.find((node) => node.id === "default_notice")!.when = {
    path: "event.kind",
    op: "ne",
    value: "approval.created",
  } as never;
  core.s.put(
    "treeSettings",
    { root, tombstones: ["wake_context"], version: state.version + 1 },
    "bot_tree",
  );

  const next = await restart();
  const synced = next.tree.root();
  assert.deepEqual(ids(synced, "safety"), ["native", "mcp"]);
  assert.ok(!ids(synced, "dispatch").includes("feed_delivery"));
  const context = ids(synced, "context_assembly");
  assert.ok(context.includes("plan_context"), "new built-in nodes are added");
  assert.ok(!context.includes("wake_context"), "owner removal is kept");
  const notice = [...entries(synced)].find(
    (node) => node.id === "default_notice",
  )!;
  assert.doesNotMatch(JSON.stringify(notice.when), /approval\.created/);
});

test("the owner restores any earlier tree version or the default tree", async (t) => {
  const { core, restart } = fixture(t);
  const { tree, s } = core;
  const revision = () => tree.root().revision;
  const first = treeCommits(s.home, 0).commits[0].sha;

  tree.toggle("event_reminder", false, revision());
  const rule = tree.save("main", "报销提示", {
    on: "message.received",
    root: { type: "remind", template: "请保留发票" },
  });
  tree.setLimits({ turns: 3 }, revision());
  const edited = treeCommits(s.home, 0).commits[0].sha;

  tree.remove("main", rule.id, s.need(rule.id).revision, true);
  tree.edit("plan_context", { op: "remove" }, revision());
  const find = (id: string) =>
    [...entries(tree.root())].find((node) => node.id === id);
  assert.equal(find("plan_context"), undefined);

  tree.restore(edited, revision());
  assert.ok(find("plan_context"));
  assert.equal(find("event_reminder")!.enabled, false);
  assert.equal(s.get(rule.id)?.title, "报销提示");
  assert.equal(s.need(rule.id).spec.root.template, "请保留发票");
  assert.equal(treeCommits(s.home, 0).commits[0].operation, "restore");

  const next = await restart();
  assert.equal(
    [...entries(next.tree.root())].find((node) => node.id === "event_reminder")!
      .enabled,
    false,
  );
  assert.equal(next.s.get(rule.id)?.title, "报销提示");

  assert.throws(() => next.tree.restore(first, 1), /已变更/);
  next.tree.restore(first, next.tree.root().revision);
  assert.equal(next.s.get(rule.id), undefined);

  next.tree.edit("plan_context", { op: "remove" }, next.tree.root().revision);
  const custom = next.tree.save("main", "保留", {
    on: "message.received",
    root: { type: "remind", template: "保留规则" },
  });
  next.tree.reset(next.tree.root().revision);
  const reset = next.tree.root();
  assert.ok([...entries(reset)].some((node) => node.id === "plan_context"));
  assert.equal(next.s.need("bot_tree", "treeSettings").tombstones.length, 0);
  assert.ok(next.s.get(custom.id), "custom rules survive a reset");
});
