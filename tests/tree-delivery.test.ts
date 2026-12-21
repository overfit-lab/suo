import assert from "node:assert/strict";
import test from "node:test";
import { entries } from "../packages/behavior/root.ts";
import { action } from "../packages/core/commands.ts";
import { fixture, idle, input } from "./fixture.ts";

const notice = { title: "评审", body: "日程即将开始", schedule: "sch_1" };
const event = {
  kind: "schedule.due",
  id: "due-1",
  scheduleId: "sch_1",
  notice,
  chatMessage: "参会链接已就绪",
};

test("an inbox reminder and a chat message are independent actions and only the latter enters assistant history", async (t) => {
  const { core } = fixture(t);
  const { s, tree } = core;
  const on = "report.ready";
  tree.save("main", "报告", {
    on,
    root: {
      type: "sequence",
      children: [
        {
          type: "remind",
          titleTemplate: "{{event.title}}已完成",
          template: "仅收件箱",
        },
        { type: "message", template: "聊天中的{{event.title}}" },
      ],
    },
  });
  const report = { id: "done", kind: on, title: "周报" };
  await core.fire("main", report);
  await core.fire("main", report);
  assert.deepEqual(
    s.all("inbox").map((r) => [r.title, r.body]),
    [["周报已完成", "仅收件箱"]],
  );
  assert.deepEqual(
    s.messages("main").map((r) => r.text),
    ["聊天中的周报"],
  );
  assert.equal(s.all("run").length, 0);
  let history: string[] = [];
  core.runtime.run = async (request) => {
    history = request.context.history?.map((row) => row.text) ?? [];
    return "已查看";
  };
  core.submit("main", input("进度如何"), "web");
  await idle(core);
  assert.ok(history.includes("聊天中的周报"));
  assert.ok(!history.includes("仅收件箱"));
});

test("the default event branch sends only the supplied content, once per action", async (t) => {
  const { core } = fixture(t);
  const { s, tree } = core;
  for (const item of [
    { ...event, chatMessage: undefined },
    { ...event, id: "message-only", notice: undefined },
    { ...event, id: "both" },
  ]) {
    const decision = tree.decide("event", item.kind, "main", { event: item });
    assert.deepEqual(
      decision.actions.map((action) => action.type),
      [
        ...(item.notice ? ["remind"] : []),
        ...(item.chatMessage ? ["message"] : []),
      ],
    );
    await core.fire("main", item);
    await core.fire("main", item);
  }
  assert.deepEqual(
    s.all("inbox").map((r) => [r.title, r.body, r.schedule]),
    Array(2).fill([notice.title, notice.body, notice.schedule]),
  );
  assert.deepEqual(
    s.messages("main").map((m) => m.text),
    [event.chatMessage, event.chatMessage],
  );
  assert.equal(s.queue().length, 0);
  assert.equal(s.all("run").length, 0);
});

for (const operation of ["notify_owner", "message_send"]) {
  test(`the ${operation} guard applies to built-in and authored actions independently`, async (t) => {
    const { core } = fixture(t);
    const { s, tree } = core;
    tree.save("main", "权限限制", {
      phase: "before_action",
      on: operation,
      root: { type: "stop" },
    });
    tree.save("main", "我的规则", {
      on: "report.ready",
      root: {
        type: "parallel",
        policy: "collect",
        children: [
          { type: "remind", template: "报告已就绪" },
          { type: "message", template: "查看报告" },
        ],
      },
    });
    await core.fire("main", event);
    await core.fire("main", { kind: "report.ready" });
    const inbox = s
      .all("inbox")
      .filter((r) => r.title === notice.title || r.title === "我的规则");
    assert.equal(inbox.length, operation === "notify_owner" ? 0 : 2);
    assert.equal(
      s.messages("main").length,
      operation === "message_send" ? 0 : 2,
    );
  });
}

test("retrying one branch preserves the deliveries of distinct sibling actions", async (t) => {
  const { core } = fixture(t);
  const { tree, s } = core;
  const on = "report.ready";
  const rule = tree.save("main", "通知", {
    on,
    root: {
      type: "retry",
      count: 2,
      children: [
        {
          type: "sequence",
          children: [
            { type: "remind", template: "准备中" },
            { type: "message", template: "正在整理" },
            { type: "message", template: "等待完成" },
            {
              type: "condition",
              path: "event.title",
              op: "eq",
              value: "已完成",
            },
          ],
        },
      ],
    },
  });
  await core.fire("main", { kind: on, title: "准备中" });
  assert.equal(
    s.all("execution").find((row) => row.ruleId === rule.id)?.trace[0].attempts,
    3,
  );
  assert.deepEqual(
    s.all("inbox").map((row) => row.body),
    ["准备中"],
  );
  assert.deepEqual(
    s.messages("main").map((row) => row.text),
    ["正在整理", "等待完成"],
  );
});

test("a scheduled message and its reminder can be switched off separately", async (t) => {
  const { core } = fixture(t);
  const { tree, s } = core;
  const at = Date.now() + 1500;
  tree.toggle("event_message", false, 0);
  core.schedule("main", "只提醒", at);
  await core.poll(at);
  await idle(core);
  tree.toggle("event_message", true, 1);
  tree.toggle("event_reminder", false, 2);
  core.schedule("main", "只发消息", at + 5000);
  await core.poll(at + 5000);
  await idle(core);
  assert.deepEqual(
    s.all("inbox").map((row) => row.title),
    ["只提醒"],
  );
  assert.deepEqual(
    s.messages("main").map((row) => row.text),
    ["Reminder · 只发消息"],
  );
});

test("completed background tasks deliver one inbox reminder and one AI summary without duplicating a raw chat message", async (t) => {
  const { core } = fixture(t);
  const { s, tree } = core;
  const instructions: string[] = [];
  core.runtime.run = async (request) => {
    if (request.tools.result_submit) {
      await request.tools.result_submit.call({ summary: "原始执行结果" });
      return "原始执行结果";
    }
    instructions.push(request.input);
    return "AI 汇总后的结论";
  };
  const task = core.task("main", "整理日报", { auto: true });
  await core.background(task);
  await core.poll();
  await idle(core);

  assert.deepEqual(
    s
      .all("inbox")
      .filter((row) => row.task)
      .map((row) => [row.title, row.body, row.task]),
    [["整理日报", "原始执行结果", task.id]],
  );
  const visible = s.messages("main").filter((m) => !m.meta.taskReport);
  assert.deepEqual(
    visible.map((m) => [m.role, m.text]),
    [["assistant", "AI 汇总后的结论"]],
  );

  // Turning off event_reminder suppresses inbox while keeping the AI summary.
  tree.toggle("event_reminder", false, tree.root().revision);
  tree.edit(
    "task_report",
    { op: "update", reason: "请用一句话总结" },
    tree.root().revision,
  );
  const second = core.task("main", "检查依赖", { auto: true });
  await core.background(second);
  await core.poll();
  await idle(core);

  assert.equal(s.all("inbox").filter((row) => row.task).length, 1);
  assert.match(instructions.at(-1) ?? "", /请用一句话总结/);
  assert.equal(
    s.messages("main").filter((m) => !m.meta.taskReport).length,
    2,
  );

  // Turning off task_report and editing event_reminder delivers only the customized reminder.
  tree.toggle("event_reminder", true, tree.root().revision);
  tree.toggle("task_report", false, tree.root().revision);
  tree.edit(
    "event_reminder",
    {
      op: "update",
      titleTemplate: "完成：{{event.notice.title}}",
      template: "摘要：{{event.notice.body}}",
    },
    tree.root().revision,
  );
  const third = core.task("main", "清理缓存", { auto: true });
  await core.background(third);
  await core.poll();
  await idle(core);

  assert.deepEqual(
    s
      .all("inbox")
      .filter((row) => row.task === third.id)
      .map((row) => [row.title, row.body]),
    [["完成：清理缓存", "摘要：原始执行结果"]],
  );
  assert.equal(
    s.messages("main").filter((m) => !m.meta.taskReport).length,
    2,
  );

  // note mode delivers a single chat message with no inbox reminder and no AI summary.
  const noted = core.task("main", "静默记录", { auto: true, notify: "note" });
  await core.background(noted);
  await core.poll();
  await idle(core);
  assert.equal(
    s.all("inbox").filter((row) => row.task === noted.id).length,
    0,
  );
  assert.equal(
    s.messages("main").filter((m) => m.meta.task === noted.id).length,
    1,
  );
});
