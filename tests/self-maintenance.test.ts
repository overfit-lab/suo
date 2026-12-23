import test from "node:test";
import assert from "node:assert/strict";
import { fixture, idle, input } from "./fixture.ts";
import { testModel } from "./assistant.ts";
import { entries, type Entry } from "../packages/behavior/root.ts";
import type { Suo } from "../packages/core/index.ts";

async function turn(core: Suo, text: string, id = "main") {
  const { messageId } = core.conversations.send(id, input(text));
  await core.turn(core.s.msg(messageId));
  await idle(core);
  return core.s.all("learningState", id)[0]?.settledAt;
}

async function tick(core: Suo, now: number) {
  await core.poll(now);
  await idle(core);
}

test("six experiences are curated locally, then one quiet batch supplies memories and idle evidence supplies skills", async (ctx) => {
  const { core } = fixture(ctx);
  const { s } = core;
  s.patch("preferences", { values: { ...s.prefs(), quiet: "" } });
  const calls: number[] = [];
  core.runtime.reflect = async ({ input }) => {
    const data = JSON.parse(input);
    calls.push(data.turns.length);
    if (calls.length === 2) assert.ok(data.experiences.length > 0);
    return JSON.stringify({
      memories: [{ title: `按项目分组${calls.length}` }],
      skills: [{ title: "整理项目", description: "列出项目进展和风险" }],
    });
  };
  for (let index = 1; index <= 5; index++)
    await turn(core, `请按项目整理第${index}份报告`);
  await tick(core, Date.now());
  assert.equal(core.tree.activity.snapshot().experience_curation?.uses ?? 0, 0);
  const sixth = await turn(core, "记住 项目报告按项目分组");
  await tick(core, sixth);
  assert.equal(core.tree.activity.snapshot().experience_curation.uses, 1);
  assert.equal(s.all("learningReport").length, 0);
  assert.equal(
    s.all("usage").filter((row) => row.lane === "autonomous").length,
    0,
  );
  for (let index = 7; index <= 12; index++)
    await turn(core, `请按项目整理第${index}份报告`);
  const last = s.all("learningState")[0].settledAt;
  await tick(core, sixth + 59_999);
  assert.equal(core.tree.activity.snapshot().experience_curation.uses, 1);
  await tick(core, sixth + 60_000);
  assert.equal(core.tree.activity.snapshot().experience_curation.uses, 2);
  await tick(core, last + 299_999);
  assert.deepEqual(calls, []);
  await tick(core, last + 300_000);
  assert.deepEqual(calls, [12]);
  assert.equal(s.all("skill").length, 0);
  const peer = core.conversations.new({ title: "其他聊天" });
  s.patch(peer.id, { activity: last + 600_000 });
  await tick(core, last + 2_399_999);
  assert.deepEqual(calls, [12]);
  await tick(core, last + 2_400_000);
  await tick(core, last + 3_000_000);
  assert.deepEqual(calls, [12, 12]);
  assert.equal(s.all("skill")[0].title, "整理项目");
  assert.equal(
    core.memory.owner("main").some((row) => row.title === "按项目分组2"),
    false,
  );
});

test("the last turn restarts the quiet window in a secondary chat", async (ctx) => {
  const { core } = fixture(ctx);
  core.start();
  core.s.patch("preferences", { values: { ...core.s.prefs(), quiet: "" } });
  const { id } = core.conversations.new({ title: "资料整理" });
  const first = await turn(core, "整理客户反馈的第一部分", id);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(core.s.all("learningReport").length, 0);
  await tick(core, first + 299_999);
  const last = await turn(core, "整理客户反馈的第二部分", id);
  await tick(core, first + 300_000);
  assert.equal(core.s.all("learningReport").length, 0);
  await tick(core, last + 300_000);
  assert.equal(core.s.all("learningReport", id)[0].sources.length, 2);
});

test("maintenance leaves native context pressure and chat history intact", async (ctx) => {
  const { core } = fixture(ctx);
  const { s } = core;
  s.patch("preferences", { values: { ...s.prefs(), "learning.mode": "off" } });
  const { id } = core.conversations.new({ title: "长对话" });
  await turn(core, "请列出项目的详细计划", id);
  const history = s.messages(id);
  const { lastSeq } = s.need(id);
  const pressure = async (used: number, seq = lastSeq - 1) => {
    s.patch(id, { contextUsage: { used, window: 1000, lastSeq: seq } });
    await tick(core, Date.now());
  };
  await pressure(700, lastSeq - 2);
  await pressure(699);
  await pressure(980);
  await tick(core, Date.now());
  assert.equal(s.need(id).contextUsage.used,980);
  assert.equal(s.all("compaction").length,0);
  assert.deepEqual(s.messages(id), history);
  assert.equal(s.all("learningReport").length, 0);
});

test("upgrading the old maintenance branch keeps the chosen assistant and disabled evolution", async (ctx) => {
  const { core, restart } = fixture(ctx);
  const root: Entry = core.s.need("bot_tree").root;
  const nodes = new Map([...entries(root)].map((entry) => [entry.id, entry]));
  const parent = nodes.get("self_maintenance")!;
  parent.customStart = 1;
  nodes.get("learning_evolution")!.children!.shift();
  Object.assign(nodes.get("memory_consolidation")!, {
    id: "quiet_review",
    builtin: "quiet_review",
    agent: testModel,
    when: { path: "learning.reviewTurns", op: "gt", value: 0 },
  });
  Object.assign(nodes.get("tree_evolution")!, {
    id: "dreaming",
    builtin: "dreaming",
    enabled: false,
  });
  core.s.patch("bot_tree", { root, format: 4 });
  const next = await restart();
  const migrated = new Map(
    [...entries(next.tree.root())].map((entry) => [entry.id, entry]),
  );
  assert.equal(migrated.get("memory_consolidation")!.agent, testModel);
  assert.equal(migrated.get("tree_evolution")!.enabled, false);
  assert.equal(migrated.has("context_compaction"),false);
  assert.ok(migrated.has("experience_curation"));
  next.s.patch("preferences", { values: { ...next.s.prefs(), quiet: "" } });
  const settled = await turn(next, "请检查项目中的测试结果");
  await tick(next, settled + 299_999);
  assert.equal(next.s.all("learningReport").length, 0);
  await tick(next, settled + 300_000);
  assert.equal(next.s.all("learningReport")[0].stage, "memory_consolidation");
});

test("a parent controls real review, consolidation and distillation actions and their execution history", async (t) => {
  const { core } = fixture(t);
  const { tree, s } = core;
  s.patch("preferences", { values: { ...s.prefs(), quiet: "" } });
  tree.setLimits({ turns: 1 }, 0);
  tree.toggle("self_maintenance", false, 1);
  core.submit("main", input("请整理这次完成的工作"), "web");
  await idle(core);
  const poll = async () => {
    await core.poll(Date.now() + 1_800_000);
    await idle(core);
  };
  await poll();
  assert.equal(s.all("learningReport").length, 0);
  tree.toggle("self_maintenance", true, 2);
  await poll();
  assert.equal(s.all("learningReport")[0].stage, "memory_consolidation");
  assert.ok(tree.overview().lit.includes("memory_consolidation"));
  await poll();
  const decisions = s.decisions("main", "clock.tick", "event");
  assert.equal(decisions.length, 2);
  const lit = tree.overview().lit;
  for (const name of [
    "root",
    "self_maintenance",
    "learning_evolution",
    "consolidation",
    "tree_evolution",
    "distill",
  ])
    assert.ok(lit.includes(name), name);
  assert.equal(tree.activity.snapshot().distill.uses, 1);
  await poll();
  assert.equal(s.all("learningReport").length, 2);
});

test("a cooling-down root clock.tick rule yields to a queued review on the next tick", async (t) => {
  const { core } = fixture(t);
  const { tree, s } = core;
  s.patch("preferences", { values: { ...s.prefs(), quiet: "" } });
  const rule = tree.save("main", "优先处理", {
    phase: "event",
    on: "clock.tick",
    parent: "root",
    root: { type: "cooldown", seconds: 3600, children: [{ type: "nothing" }] },
  });
  core.submit("main", input("请整理这次调试过程中遇到的问题"), "web");
  await idle(core);
  const now = Date.now() + 300_000;
  await core.poll(now);
  await idle(core);
  assert.equal(s.need(rule.id).hits, 1);
  assert.equal(s.all("learningReport").length, 0);
  await core.poll(now + 1000);
  await idle(core);
  assert.equal(s.need(rule.id).hits, 1);
  assert.equal(s.all("learningReport")[0].stage, "memory_consolidation");
});

test("changing the idle policy keeps a running batch exclusive", async (t) => {
  const { core } = fixture(t);
  core.s.patch("preferences", { values: { ...core.s.prefs(), quiet: "" } });
  core.tree.edit("learning_evolution", { op: "guard", when: null }, 0);
  core.submit("main", input("复盘这个项目的本周进度"), "web");
  await idle(core);
  const wait = Promise.withResolvers<string>();
  let calls = 0;
  core.runtime.reflect = async () => {
    calls++;
    return wait.promise;
  };
  try {
    await core.poll(Date.now() + 1_800_000);
    await core.poll(Date.now() + 1_800_000);
    assert.equal(calls, 1);
  } finally {
    wait.resolve("{}");
    await idle(core);
  }
  assert.equal(core.s.all("learningReport").length, 1);
});
