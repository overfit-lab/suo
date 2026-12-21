import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fixture, idle, input } from "./fixture.ts";
import { enqueue, replay } from "../packages/events/index.ts";
import { action } from "../packages/core/commands.ts";
import { tick } from "../packages/behavior/evaluator.ts";

test("a branch stop halts its own running children and preserves other rules", async (context) => {
  const { core } = fixture(context);
  const root = {
    type: "sequence",
    children: [
      {
        type: "parallel",
        children: [
          { type: "agent", reason: "等待" },
          {
            type: "sequence",
            children: [
              { type: "agent", reason: "检查" },
              { type: "stop", target: "branch" },
            ],
          },
        ],
      },
      { type: "remind", template: "多余提醒" },
    ],
  };
  assert.deepEqual(
    tick(root, {}).plan.map((step) => step.type),
    ["agent", "agent", "stop"],
  );
  core.tree.save("main", "检查", {
    parent: "root",
    on: "message.received",
    root,
  });
  core.tree.save("main", "保留", {
    parent: "root",
    on: "message.received",
    root: { type: "remind", template: "保留提醒" },
  });
  let waiting: AbortSignal | undefined;
  core.runtime.run = async (request) => {
    if (request.context.instructions === "检查") return "检查完毕";
    waiting = request.signal;
    return sleep(3000, "迟到", { signal: waiting });
  };
  const first = core.submit("main", input("开始"), "web");
  await idle(core);
  assert.ok(waiting?.aborted);
  assert.equal(core.s.msg(first.messageId).status, "done");
  assert.deepEqual(
    core.s.all("inbox").map((row) => row.title),
    ["保留"],
  );
  assert.equal(core.s.byStatus("run", "running").length, 0);
});

test("a stale or cross-chat stop never redirects to another reply", async (context) => {
  const { core } = fixture(context);
  const other = core.chats.new({});
  core.tree.save("main", "停止报告", {
    on: "report.ready",
    root: { type: "stop" },
  });
  const release = Promise.withResolvers<string>();
  core.runtime.run = () => release.promise;
  const first = core.submit("main", input("先停我"), "web");
  core.drain();
  const id = core.s.all("run")[0].id;
  const next = core.submit("main", input("继续"), "web");
  core.drain();
  try {
    await assert.rejects(action(core, other.id, "stop", { id }));
    await action(core, "main", "stop", { id });
    await context.waitFor(() =>
      assert.equal(core.s.msg(first.messageId).status, "cancelled"),
    );
    await assert.rejects(action(core, "main", "stop", { id }));
    await core.fire("main", { kind: "report.ready" });
    assert.equal(core.s.msg(next.messageId).status, "running");
  } finally {
    release.resolve("继续完成");
  }
  await idle(core);
  assert.equal(core.s.msg(next.messageId).status, "done");
});

for (const phase of ["event", "after_action"]) {
  test(
    `${phase} stop cancels its own turn while a newer reply continues`,
    { timeout: 5000 },
    async (context) => {
      const { core } = fixture(context);
      const firstReady = Promise.withResolvers<void>();
      const secondReady = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      if (phase === "event") {
        core.tree.save("main", "结束首条", {
          on: "message.received",
          root: {
            type: "sequence",
            children: [
              {
                type: "condition",
                path: "event.text",
                op: "eq",
                value: "首条",
              },
              { type: "agent" },
              { type: "stop" },
              { type: "remind", template: "多余提醒" },
            ],
          },
        });
      } else {
        core.tree.save("main", "查完停止", {
          phase,
          on: "time_get",
          root: { type: "stop" },
        });
      }
      core.runtime.run = async (request) => {
        if (request.input === "首条") {
          firstReady.resolve();
          await secondReady.promise;
          if (phase === "after_action") await request.tools.time_get.call({});
          return "首条结果";
        }
        secondReady.resolve();
        await release.promise;
        return "第二条结果";
      };
      const first = core.submit("main", input("首条"), "web");
      await firstReady.promise;
      const next = core.submit("main", input("第二条"), "web");
      try {
        await context.waitFor(() =>
          assert.notEqual(core.s.msg(first.messageId).status, "running"),
        );
        assert.equal(core.s.msg(next.messageId).status, "running");
        assert.equal(core.s.msg(first.messageId).status, "cancelled");
      } finally {
        release.resolve();
      }
      await idle(core);
      assert.equal(core.s.msg(next.messageId).status, "done");
      assert.equal(core.s.messages("main").at(-1)?.text, "第二条结果");
      assert.equal(core.s.all("inbox").length, 0);
    },
  );
}

test("a stopped dispatch cancels the task and its attempt", async (context) => {
  const { core } = fixture(context);
  core.tree.save("main", "终止派遣", {
    on: "task.dispatched",
    root: { type: "stop" },
  });
  const task = core.task("main", "检查", { auto: true });
  await idle(core);
  const row = core.s.need(task.id);
  assert.equal(row.status, "cancelled");
  assert.equal(core.s.need(row.runId).status, "cancelled");
  const decision = core.s
    .all("decision")
    .find((item) => item.eventId === row.runId)!;
  assert.equal(decision.status, "cancelled");
  assert.equal(decision.trace[0].status, "cancelled");
  assert.equal(core.s.all("inbox").length, 0);
});

test(
  "a running turn lets the same chat finish another message independently",
  { timeout: 4000 },
  async (context) => {
    const { core } = fixture(context);
    const slow = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    const second = Promise.withResolvers<void>();
    core.runtime.run = async (request) => {
      if (request.input === "第一条") {
        started.resolve();
        await slow.promise;
      } else second.resolve();
      return request.input + "完成";
    };
    const first = core.submit("main", input("第一条"), "web");
    await started.promise;
    const next = core.submit("main", input("第二条"), "web");
    await second.promise;
    await sleep(0);
    assert.equal(core.s.msg(next.messageId).status, "done");
    assert.equal(core.s.msg(first.messageId).status, "running");
    slow.resolve();
    await idle(core);
    assert.equal(core.s.msg(first.messageId).status, "done");
  },
);

test("a retry re-enters its subtree, the selector handles failure and the sequence reads the chosen output", async (context) => {
  const { core } = fixture(context);
  const calls: string[] = [];
  const rule = core.tree.save("main", "处理", {
    on: "message.received",
    root: {
      type: "sequence",
      children: [
        { type: "message", template: "开始" },
        {
          type: "selector",
          children: [
            {
              type: "retry",
              count: 2,
              children: [{ type: "agent", reason: "首选" }],
            },
            { type: "agent", reason: "备用", output: "answer" },
          ],
        },
        { type: "condition", path: "results.answer", op: "eq", value: "收到" },
        { type: "message", template: "结束 · {{results.answer}}" },
      ],
    },
  });
  core.runtime.run = async (request) => {
    const name = request.context.instructions!;
    calls.push(name);
    if (name === "首选") throw new Error("暂时忙碌");
    return "收到";
  };
  core.submit("main", input("测试"), "web");
  await idle(core);
  assert.deepEqual(calls, ["首选", "首选", "首选", "备用"]);
  const { activity } = core.tree.overview();
  const [retry, fallback] = rule.spec.root.children[1].children;
  const first = activity[retry.children[0].leafId];
  assert.equal(first.uses, 3);
  assert.equal(first.failed, 3);
  assert.equal(first.done, 0);
  assert.equal(activity[fallback.leafId].uses, 1);
  assert.equal(activity[fallback.leafId].done, 1);
  assert.deepEqual(
    core.s.messages("main").map((message) => message.text),
    ["测试", "开始", "收到", "结束 · 收到"],
  );
});

test("leaf activity follows nodes through edits, reorder and restart, excluding previews and skipped actions", async (context) => {
  const { core, restart } = fixture(context);
  const rule = core.tree.save("main", "次数", {
    on: "custom.count",
    dedupeBy: ["event.text"],
    root: {
      type: "sequence",
      children: [
        { type: "condition", path: "event.text", op: "eq", value: "匹配" },
        { type: "nothing" },
      ],
    },
  });
  const kind = rule.spec.on;
  const [condition, actionNode] = rule.spec.root.children;
  for (const text of ["错过", "匹配", "匹配"])
    await core.fire("main", { kind, text });
  const { activity } = core.tree.overview();
  assert.equal(activity[condition.leafId].uses, 3);
  assert.equal(activity[condition.leafId].done, 2);
  assert.equal(activity[actionNode.leafId].uses, 1);
  core.tree.decide("event", kind, "main", { event: { kind, text: "匹配" } });
  replay(core.s, "main", rule.spec);
  const next = await restart();
  assert.deepEqual(next.tree.overview().activity, activity);
  rule.spec.root.children = [{ type: "nothing" }, condition, actionNode];
  const updated = next.tree.save(
    "main",
    "改名",
    rule.spec,
    rule.id,
    next.s.need(rule.id).revision,
  );
  const [added, moved, kept] = updated.spec.root.children;
  assert.equal(next.tree.overview().activity[kept.leafId].uses, 1);
  assert.equal(next.tree.overview().activity[added.leafId], undefined);
  await next.fire("main", { kind, text: "匹配" });
  const after = next.tree.overview().activity;
  assert.equal(after[moved.leafId].uses, 4);
  assert.equal(after[kept.leafId].uses, 2);
  assert.equal(after[added.leafId].uses, 1);
});

test(
  "parallel any starts both actions and halts the losing sequence before its next action",
  { timeout: 4000 },
  async (context) => {
    const { core } = fixture(context);
    const slow = Promise.withResolvers<string>();
    const started: string[] = [];
    let stopped = false;
    core.tree.save("main", "竞速", {
      on: "message.received",
      root: {
        type: "parallel",
        policy: "any",
        children: [
          {
            type: "sequence",
            children: [
              { type: "agent", reason: "慢" },
              { type: "message", template: "迟到" },
            ],
          },
          { type: "agent", reason: "快" },
        ],
      },
    });
    core.runtime.run = async (request) => {
      started.push(request.context.instructions!);
      if (request.context.instructions === "快") return "完成";
      request.signal.addEventListener("abort", () => {
        stopped = true;
      });
      return slow.promise;
    };
    core.submit("main", input("开始"), "web");
    await idle(core);
    assert.deepEqual(started, ["慢", "快"]);
    assert.ok(stopped);
    assert.equal(core.s.byStatus("run", "running").length, 0);
    slow.resolve("迟到");
    await sleep(0);
    assert.deepEqual(
      core.s.messages("main").map((message) => message.text),
      ["开始", "完成"],
    );
  },
);

test("a timeout aborts only its child, allowing the fallback to run", async (context) => {
  const { core } = fixture(context);
  core.tree.save("main", "限时", {
    on: "message.received",
    root: {
      type: "selector",
      children: [
        { type: "timeout", seconds: 0.025, children: [{ type: "agent" }] },
        { type: "message", template: "稍后处理" },
      ],
    },
  });
  let stopped = false;
  core.runtime.run = async (request) => {
    try {
      return await sleep(3000, "迟到", { signal: request.signal });
    } finally {
      stopped = request.signal.aborted;
    }
  };
  core.submit("main", input("开始"), "web");
  await idle(core);
  assert.ok(stopped);
  assert.equal(core.s.messages("main").at(-1)?.text, "稍后处理");
});

test(
  "a pending event leaves the scheduler available for reminders",
  { timeout: 4000 },
  async (context) => {
    const { core } = fixture(context);
    core.tree.save("main", "跟进", {
      on: "report.ready",
      root: { type: "agent" },
    });
    const slow = Promise.withResolvers<string>();
    core.runtime.run = () => slow.promise;
    enqueue(core.s, "main", { kind: "report.ready" });
    await core.poll();
    const due = Date.now() + 1000;
    core.schedule("main", "准时", due);
    await core.poll(due);
    assert.equal(core.s.all("inbox")[0].title, "准时");
    assert.equal(core.s.byStatus("execution", "running").length, 1);
    slow.resolve("完成");
    await idle(core);
  },
);
