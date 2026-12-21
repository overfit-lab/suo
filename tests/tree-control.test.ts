import test from "node:test";
import assert from "node:assert/strict";
import { fixture, idle, input } from "./fixture.ts";
import { entries } from "../packages/behavior/root.ts";
import { treeCommits, treeDiff } from "../packages/behavior/versions.ts";
import { replay, preview } from "../packages/behavior/replay.ts";
import { action } from "../packages/core/commands.ts";

const remind = (template: string) => ({ type: "remind", template });
const on = "message.received";

test("replay and preview respect the winning sibling and the order of a proposed replacement", async (t) => {
  const { core } = fixture(t);
  const { s, tree } = core;
  const first = tree.save("main", "甲", { on, order: 10, root: remind("甲") });
  const second = tree.save("main", "乙", { on, order: 20, root: remind("乙") });
  await core.fire("main", { kind: on, text: "示例" });
  assert.deepEqual(
    s
      .all("inbox")
      .toReversed()
      .map((m) => m.body),
    ["甲"],
  );
  const cursor = s.cursor();
  assert.deepEqual(replay(s, "main", second.spec), {
    total: 1,
    matched: 0,
    agreed: 0,
    unknown: 0,
  });
  const next = { ...second.spec, order: 5 };
  assert.deepEqual(replay(s, "main", next, second.id), {
    total: 1,
    matched: 1,
    agreed: 0,
    unknown: 0,
  });
  const sample = preview(s, "main", next, { event: { kind: on } }, second.id);
  assert.ok(sample.changed);
  assert.ok(sample.before.some((row) => row.path === first.id));
  assert.ok(sample.trace.some((row) => row.path === second.id));
  assert.equal(sample.plan[0].text, "乙");
  assert.equal(s.cursor(), cursor);
});

test("a dispatch claim preempts maintenance before either asynchronous action can finish", async (t) => {
  const { core } = fixture(t);
  const { s, tree } = core;
  const low = tree.save("main", "备用", {
    on,
    parent: "self_maintenance",
    root: remind("备用"),
  });
  const high = tree.save("main", "接手", { on, root: remind("优先") });
  await core.fire("main", { kind: on });
  assert.equal(s.need(low.id).hits, 0);
  assert.equal(s.need(high.id).hits, 1);
  assert.deepEqual(
    s
      .all("inbox")
      .toReversed()
      .map((m) => m.body),
    ["优先"],
  );
  tree.toggle("dispatch", false, 0);
  await core.fire("main", { kind: on });
  assert.equal(s.need(low.id).hits, 1);
  assert.equal(s.need(high.id).hits, 1);
  assert.deepEqual(
    s
      .all("inbox")
      .toReversed()
      .map((m) => m.body),
    ["优先", "备用"],
  );
});

test("a nested condition, position change and unwrapping survive restart and change live routing", async (t) => {
  const { core, restart, home } = fixture(t);
  const { tree } = core;
  tree.edit(
    "owner_message",
    { op: "wrap", type: "selector", title: "按来源回复" },
    0,
  );
  const wrapper = [...entries(tree.root())].find(
    (node) => node.title === "按来源回复",
  )!;
  tree.edit(
    wrapper.id,
    {
      op: "guard",
      when: {
        all: [
          { path: "event.source", op: "eq", value: "web" },
          { not: { path: "event.text", op: "contains", value: "跳过" } },
        ],
      },
    },
    1,
  );
  tree.edit("default_notice", { op: "move", parent: wrapper.id, index: 1 }, 2);
  assert.throws(() => tree.edit("safety", { op: "guard", when: null }, 3));
  assert.throws(() =>
    tree.edit("owner_message", { op: "move", parent: "safety", index: 0 }, 3),
  );
  const next = await restart();
  const route = (source: string, text: string) =>
    next.tree.decide("event", on, "main", {
      event: { source, text, notice: { title: "提醒" } },
    }).route;
  assert.equal(route("web", "收到"), "agent");
  assert.equal(route("web", "跳过"), "none");
  assert.equal(route("qq", "收到"), "none");
  next.tree.edit(
    "default_notice",
    { op: "move", parent: wrapper.id, index: 0 },
    3,
  );
  assert.equal(route("web", "收到"), "handled");
  next.tree.edit(wrapper.id, { op: "unwrap" }, 4);
  assert.equal(route("qq", "收到"), "handled");
  assert.match(
    treeDiff(home, treeCommits(home, 0).commits[0].sha).diff,
    /按来源回复/,
  );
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
    await core.poll();
    await idle(core);
  };
  await poll();
  assert.equal(s.all("learningReport").length, 0);
  tree.toggle("self_maintenance", true, 2);
  await poll();
  assert.equal(s.all("learningReport")[0].stage, "quiet_review");
  assert.ok(tree.overview().lit.includes("quiet_review"));
  await poll();
  const decisions = s.decisions("main", "clock.tick", "event");
  assert.equal(decisions.length, 2);
  const lit = tree.overview().lit;
  for (const name of [
    "root",
    "self_maintenance",
    "learning_evolution",
    "consolidation",
    "dreaming",
    "distill",
  ])
    assert.ok(lit.includes(name), name);
  assert.equal(tree.activity.snapshot().distill.uses, 1);
  await poll();
  assert.equal(s.all("learningReport").length, 2);
});

test("clock.tick rules honor time conditions and persisted cooldowns across restart with zero-hit silence", async (t) => {
  const { core, restart } = fixture(t);
  core.s.patch("preferences", {
    values: { ...core.s.prefs(), quiet: "", timezone: "UTC" },
  });
  const rule = core.tree.save("main", "午间提醒", {
    on: "clock.tick",
    parent: "self_maintenance",
    root: {
      type: "cooldown",
      seconds: 3600,
      children: [
        {
          ...remind("午间"),
          when: {
            all: [
              { path: "hour", op: "eq", value: 12 },
              { path: "minute", op: "eq", value: 30 },
              { path: "weekday", op: "eq", value: 2 },
            ],
          },
        },
      ],
    },
  });
  // 2032-03-02 is Tuesday (weekday === 2)
  const at = (hour: number, minute = 30) => Date.UTC(2032, 2, 2, hour, minute);
  await core.poll(at(11, 30));
  await idle(core);
  assert.equal(core.s.need(rule.id).hits, 0);
  assert.equal(core.s.decisions("main", "clock.tick", "event").length, 0);

  await core.poll(at(12, 30));
  await idle(core);
  assert.equal(core.s.need(rule.id).hits, 1);

  const next = await restart();
  await next.poll(at(12, 30) + 1000);
  await idle(next);
  assert.equal(next.s.need(rule.id).hits, 1);

  await next.poll(at(12, 30) + 7 * 86400000);
  await idle(next);
  assert.equal(next.s.need(rule.id).hits, 2);
});

test("conditional context sources, policy checks and versioned switches take effect on the next traversal", async (t) => {
  const { core, home } = fixture(t);
  const { tree } = core;
  tree.toggle("personal_context", false, 0);
  const rule = tree.save("main", "按需阅读", {
    phase: "context",
    on: "message",
    root: {
      type: "inject",
      providers: ["memory"],
      when: { path: "event.text", op: "contains", value: "回顾" },
    },
  });
  const memory = (text: string) =>
    tree
      .decide("context", "message", "main", { event: { text } })
      .fields.includes("memory");
  assert.equal(memory("今天"), false);
  assert.equal(memory("回顾"), true);
  await action(core, "main", "rule.disable", { id: rule.id });
  assert.equal(memory("回顾"), false);
  assert.match(
    treeDiff(home, treeCommits(home, 0).commits[0].sha).diff,
    /"enabled": false/,
  );
  tree.edit(
    "native",
    { op: "guard", when: { path: "action.name", op: "eq", value: "read" } },
    1,
  );
  assert.throws(() =>
    core.approval("main", "native", "写入", { name: "write" }),
  );
  assert.equal(
    core.approval("main", "native", "读取", { name: "read" }).status,
    "pending",
  );
});

test("context replay resolves visible message references and keeps approval details out of history", async (t) => {
  const { core } = fixture(t);
  const { tree, s } = core;
  const rule = tree.save("main", "关联资料", {
    phase: "context",
    on: "message",
    root: {
      type: "inject",
      template: "已关联",
      when: { path: "event.text", op: "contains", value: "项目日志" },
    },
  });
  core.submit("main", input("请查找本周的项目日志"), "web");
  await idle(core);
  const rows = s.decisions("main", "message", "context");
  assert.equal(rows.length, 1);
  assert.doesNotMatch(JSON.stringify(rows), /本周的项目日志/);
  assert.equal(replay(s, "main", rule.spec).matched, 1);
  tree.evaluate("before_action", "read", "main", {
    action: { name: "read", args: { sensitive: "私人操作细节" } },
  });
  const checks = s.decisions("main", "read", "before_action");
  assert.equal(checks.length, 1);
  assert.doesNotMatch(JSON.stringify(checks), /私人操作细节/);
  s.updateMessage(rows[0].facts.event.messageId, "done", { suppressed: true });
  assert.equal(replay(s, "main", rule.spec).total, 0);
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
  const now = Date.now();
  await core.poll(now);
  await idle(core);
  assert.equal(s.need(rule.id).hits, 1);
  assert.equal(s.all("learningReport").length, 0);
  await core.poll(now + 1000);
  await idle(core);
  assert.equal(s.need(rule.id).hits, 1);
  assert.equal(s.all("learningReport")[0].stage, "quiet_review");
});

test("live preview honors persisted cooldowns and replay reconstructs them from the historical clock", async (t) => {
  const { core, restart } = fixture(t);
  const rule = core.tree.save("main", "限频", {
    on,
    root: { type: "cooldown", seconds: 3600, children: [remind("收到")] },
  });
  await core.fire("main", { kind: on });
  const next = await restart();
  const current = await action(next, "main", "rule.test", { id: rule.id });
  assert.deepEqual(current.plan, []);
  assert.equal(replay(next.s, "main", rule.spec).matched, 1);
  const proposed = preview(
    next.s,
    "main",
    { ...rule.spec, root: remind("新版本") },
    { event: { kind: on } },
    rule.id,
  );
  assert.equal(proposed.plan[0].text, "新版本");
  assert.equal(next.s.need(rule.id).hits, 1);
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
    await core.poll();
    await core.poll();
    assert.equal(calls, 1);
  } finally {
    wait.resolve("{}");
    await idle(core);
  }
  assert.equal(core.s.all("learningReport").length, 1);
});

test("soft built-in nodes support update, child add and remove while hard invariants stay protected", async (t) => {
  const { core, restart } = fixture(t);
  const { tree } = core;
  assert.throws(() =>
    tree.edit(
      "safety",
      { op: "update", title: "篡改" },
      tree.root().revision,
    ),
  );
  assert.throws(() =>
    tree.edit("context_assembly", { op: "remove" }, tree.root().revision),
  );

  const added = tree.edit(
    "default_notice",
    {
      op: "add",
      title: "追加记录",
      node: {
        type: "message",
        when: { path: "event.kind", op: "eq", value: "schedule.due" },
        template: "附加：{{event.title}}",
      },
    },
    tree.root().revision,
  );
  assert.ok(added.nodeId);
  tree.edit(
    "event_message",
    { op: "update", template: "自定义消息 · {{event.chatMessage}}" },
    tree.root().revision,
  );
  const next = await restart();
  await next.fire("main", {
    kind: "schedule.due",
    title: "站会",
    chatMessage: "准备开会",
  });
  assert.deepEqual(
    next.s.messages("main").map((m) => m.text),
    ["自定义消息 · 准备开会", "附加：站会"],
  );
  next.tree.edit(added.nodeId!, { op: "remove" }, next.tree.root().revision);
  assert.ok(
    ![...entries(next.tree.root())].some((entry) => entry.id === added.nodeId),
  );
});

test("in-flight clock.tick rules skip re-entry while independent sibling rules still run", async (t) => {
  const { core } = fixture(t);
  const wait = Promise.withResolvers<{ status: string; data: unknown }>();
  let slowRuns = 0;
  const slowSkill = core.skills.learn(
    "main",
    {
      title: "慢速巡检",
      description: "模拟耗时巡检",
      program:
        "export function main() { return { status: 'ok', data: { ok: true } }; }",
      test: "export function main() { return true; }",
    },
    undefined,
    "owner",
  );
  await action(core, "main", "skill.authorize", {
    id: slowSkill.id,
    hash: slowSkill.hash,
    confirmed: true,
  });
  await core.skills.test("main", slowSkill.id);
  await action(core, "main", "skill.enable", { id: slowSkill.id });
  const originalExecute = core.skills.execute.bind(core.skills);
  core.skills.execute = async (chat, skillId, inputData, signal) => {
    if (skillId === slowSkill.id) {
      slowRuns++;
      return wait.promise as any;
    }
    return originalExecute(chat, skillId, inputData, signal);
  };
  const slowRule = core.tree.save("main", "每5分钟查邮箱", {
    on: "clock.tick",
    parent: "self_maintenance",
    root: {
      type: "cooldown",
      seconds: 300,
      children: [{ type: "skill", skillId: slowSkill.id, version: slowSkill.version }],
    },
  });
  const siblingRule = core.tree.save("main", "整点播报", {
    on: "clock.tick",
    parent: "self_maintenance",
    root: {
      type: "cooldown",
      seconds: 3600,
      children: [remind("播报")],
    },
  });
  const base = Date.UTC(2032, 2, 2, 12, 0);
  try {
    await core.poll(base);
    await core.poll(base + 1000);
    assert.equal(slowRuns, 1);
    assert.equal(core.s.need(slowRule.id).hits, 1);
    assert.equal(core.s.need(siblingRule.id).hits, 1);
  } finally {
    wait.resolve({ status: "ok", data: { ok: true } });
    await idle(core);
  }
  await core.poll(base + 2000);
  await idle(core);
  assert.equal(slowRuns, 1);
  await core.poll(base + 301000);
  await idle(core);
  assert.equal(slowRuns, 2);
});

test("Life-level rules reject legacy scope fields and invalid phase/on combinations", (t) => {
  const { core } = fixture(t);
  const side = core.chats.new({ title: "支线" });

  assert.throws(
    () =>
      core.tree.save("main", "非法作用域", {
        on: "clock.tick",
        scope: { conversationId: side.id },
        root: remind("ping"),
      }),
    /unrecognized_keys/,
  );

  assert.throws(
    () =>
      core.tree.save("main", "事件阶段误用 message", {
        phase: "event",
        on: "message",
        root: remind("ping"),
      }),
    /message\.received/,
  );

  assert.throws(
    () =>
      core.tree.save("main", "上下文阶段误用事件名", {
        phase: "context",
        on: "message.received",
        root: { type: "inject", template: "note" },
      }),
    /固定为 message/,
  );

  const saved = core.tree.save("main", "全局心跳", {
    on: "clock.tick",
    root: remind("ping"),
  });
  assert.equal(saved.spec.on, "clock.tick");

  // Built-in agent node persists model and reasoning effort and clears them when reset.
  const rev0 = core.tree.root().revision;
  core.tree.setAgent(
    "owner_message",
    "pi/openai/gpt-4.1",
    rev0,
    "gpt-5.4",
    "high",
  );
  const updated = core.tree
    .root()
    .children?.find((c) => c.id === "dispatch")
    ?.children?.find((c) => c.id === "owner_message");
  assert.equal(updated?.agent, "pi/openai/gpt-4.1");
  assert.equal(updated?.model, "gpt-5.4");
  assert.equal(updated?.effort, "high");
  core.tree.setAgent("owner_message", null, core.tree.root().revision);
  const reset = core.tree
    .root()
    .children?.find((c) => c.id === "dispatch")
    ?.children?.find((c) => c.id === "owner_message");
  assert.equal(reset?.agent, undefined);
  assert.equal(reset?.model, undefined);
  assert.equal(reset?.effort, undefined);
});
