import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { action } from "../packages/core/commands.ts";
import { fixture, idle, input } from "./fixture.ts";
import { FakeTransport, enableQq, until } from "./qqFixture.ts";

async function setup(ctx: TestContext) {
  const { core } = fixture(ctx);
  const transport = new FakeTransport();
  const qq = enableQq(core, transport, { allowedUsers: ["A", "B"] });
  core.channels.qq = qq;
  await qq.start();
  const emit = (
    openid: string,
    msgId: string,
    text: string,
    refMsgIdx?: string,
  ) =>
    transport.emit({ openid, msgId, text, refMsgIdx, receivedAt: Date.now() });
  const pending = () => core.s.byStatus("approval", "pending");
  return { core, emit, pending, sent: transport.sent, qq };
}

test("QQ sends an informative approval reminder during a live approval, then replies to the same message after the decision", async (ctx) => {
  const { core, emit, pending, sent } = await setup(ctx);
  core.runtime.run = async (request) =>
    (await request.permission({
      title: "删除旧日志",
      kind: "delete",
      rawInput: { path: "/tmp/old.log" },
    }))
      ? "继续执行"
      : "已停止";
  emit("A", "ask", "请执行");
  await until(() => sent.length === 1);
  const [approval] = pending();
  assert.ok(approval);
  assert.match(sent[0].text, /待审批.*到期/);
  assert.match(sent[0].text, /操作：删除旧日志/);
  assert.match(sent[0].text, /path: \/tmp\/old\.log/);
  emit("B", "list", "待审批");
  emit("B", "list", "待审批");
  await until(() => sent.length === 2);
  assert.match(sent[1].text, /待审批 1 项/);
  assert.match(sent[1].text, /删除旧日志/);
  assert.equal(core.s.messages("main").length, 1);
  assert.equal(pending().length, 1);
  await core.decide(approval.id, false, approval.hash, approval.revision);
  await idle(core);
  await until(() => sent.length === 3);
  assert.equal(sent[2].text, "已停止");
  assert.deepEqual(
    sent.map((m) => [m.openid, m.msgId, m.msgSeq]),
    [
      ["A", "ask", 1],
      ["B", "list", 1],
      ["A", "ask", 2],
    ],
  );
  emit("B", "list-after", "待审批");
  await until(() => sent.length === 4);
  assert.equal(sent[3].text, "当前没有待审批事项。");
});

test("QQ sends an approval reminder after the old five-minute mark within the 60-minute window", async (ctx) => {
  const { core } = fixture(ctx);
  const transport = new FakeTransport();
  let now = Date.now() - 10 * 60 * 1000;
  const qq = enableQq(core, transport, { allowedUsers: ["A"], now: () => now });
  core.channels.qq = qq;
  await qq.start();
  const started = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  core.runtime.run = async (request) => {
    started.resolve();
    await gate.promise;
    return (await request.permission({ title: "操作", kind: "delete", rawInput: {} }))
      ? "继续"
      : "停止";
  };
  transport.emit({ openid: "A", msgId: "ask", text: "执行", receivedAt: now });
  await started.promise;
  now = Date.now();
  gate.resolve();
  await until(() => transport.sent.length === 1);
  const reminder = transport.sent[0];
  assert.match(reminder.text, /待审批/);
  assert.equal(reminder.passive, true);
  assert.equal(reminder.msgId, "ask");
  const [approval] = core.s.byStatus("approval", "pending");
  await core.decide(approval.id, false, approval.hash, approval.revision);
  await idle(core);
  await qq.stop();
});

test("QQ pushes an approval reminder after the passive window and executes a quoted y/n", async (ctx) => {
  const { core } = fixture(ctx);
  const transport = new FakeTransport();
  let now = Date.now() - 61 * 60 * 1000;
  const qq = enableQq(core, transport, { allowedUsers: ["A"], now: () => now });
  core.channels.qq = qq;
  await qq.start();
  const started = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  core.runtime.run = async (request) => {
    started.resolve();
    await gate.promise;
    return (await request.permission({ title: "操作", kind: "delete", rawInput: {} }))
      ? "继续"
      : "停止";
  };
  transport.emit({ openid: "A", msgId: "ask", text: "执行", receivedAt: now });
  await started.promise;
  now = Date.now();
  gate.resolve();
  await until(() => transport.sent.length === 1);
  const reminder = transport.sent[0];
  assert.match(reminder.text, /待审批/);
  assert.match(reminder.text, /引用本消息回复 y/);
  assert.equal(reminder.passive, false);
  assert.equal(reminder.msgId, undefined);
  const [approval] = core.s.byStatus("approval", "pending");
  assert.ok(approval);
  assert.equal(core.s.get("qq_sent_" + approval.id)?.refMsgIdx, "quote-1");
  transport.emit({
    openid: "A",
    msgId: "answer",
    text: "y",
    refMsgIdx: "quote-1",
    receivedAt: now,
  });
  await until(() => transport.sent.length === 3);
  assert.equal(core.s.need(approval.id).status, "approved");
  await idle(core);
  assert.equal(transport.sent[1].passive, true);
  assert.equal(transport.sent[1].msgId, "answer");
  assert.equal(transport.sent[1].msgSeq, 1);
  assert.equal(transport.sent[2].passive, true);
  assert.equal(transport.sent[2].msgId, "answer");
  assert.equal(transport.sent[2].msgSeq, 2);
  assert.ok(transport.sent.slice(1).some((m) => /已批准/.test(m.text)));
  assert.ok(transport.sent.slice(1).some((m) => m.text === "继续"));
  await qq.stop();
});

test("Web approvals are visible on request only, and expired requests stay out of the summary", async (ctx) => {
  const { core, emit, pending, sent, qq } = await setup(ctx);
  core.runtime.run = async (r) =>
    r.input === "本机请求" ? String(await r.permission({ title: "隐私", kind: "delete", rawInput: {} })) : "完成";
  emit("A", "hi", "你好");
  await idle(core);
  core.submit("main", input("本机请求"), "web");
  await until(() => pending().length === 1);
  emit("unknown", "forbidden", "待审批");
  emit("B", "list", "待审批");
  await until(() => sent.some((m) => m.msgId === "list"));
  const [approval] = pending();
  core.s.patch(approval.id, { expires: Date.now() - 1 });
  emit("A", "again", "待审批");
  await until(() => sent.some((m) => m.msgId === "again"));
  core.stopTurn("main");
  await idle(core);
  await qq.stop();
  assert.deepEqual(
    sent.map((m) => m.msgId),
    ["hi", "list", "again"],
  );
  assert.match(sent[1].text, /待审批 1 项/);
  assert.match(sent[2].text, /没有待审批/);
});

test("a project approval is forwarded once to the QQ account that delegated the task", async (ctx) => {
  const { core, emit, pending, sent } = await setup(ctx);
  const directory = mkdtempSync(join(tmpdir(), "suo-qq-project-"));
  ctx.after(() => rmSync(directory, { recursive: true, force: true }));
  const { id } = await action(core, "main", "project.add", { title: "项目" });
  await action(core, "main", "project.bind", {
    id,
    directory,
    confirmed: true,
  });

  core.conversations.change("main", { permission: "ask" });
  core.runtime.run = async (request) => {
    const { context, tools } = request;
    if (context.source === "worker") {
      await tools.write.call({ path: "note.txt", content: "private" });
      await tools.result_submit.call({ summary: "完成" });
      return "完成";
    }
    const messageId = core.s.get(request.runId)?.messageId;
    await core.tasks.create(
      "main",
      {
        title: "修改",
        goal: "改文件",
        projectId: id,
        capability: { workspace: "write" },
        notify: "none",
        auto: true,
      },
      {
        mode: "ask",
        authority: "owner",
        ...(typeof messageId === "string" ? { messageId } : {}),
      },
    );
    core.scheduleDrain();
    return "已交办";
  };
  emit("B", "delegate", "交给项目");
  await until(() => pending().length === 1 && sent.length >= 2);
  const [approval] = pending();
  assert.equal(approval.conversationId, "main");
  const reminder = sent.find((m) => m.text.includes("待审批"))!;
  emit("B", "decision", "n", "quote-" + (sent.indexOf(reminder) + 1));
  assert.equal(core.s.need(approval.id).status, "denied");
  await idle(core);
  const reminders = sent.filter((m) => m.text.includes("待审批"));
  assert.equal(reminders.length, 1);
  assert.equal(reminders[0].openid, "B");
  assert.equal(reminders[0].msgId, "delegate");
  assert.match(reminders[0].text, /项目：项目/);
  assert.match(reminders[0].text, /任务：修改/);
  assert.match(reminders[0].text, /path: note\.txt/);
});

test("QQ requires a quote of the specific approval reminder", async (ctx) => {
  const { core, emit, pending, sent } = await setup(ctx);
  core.runtime.run = async (r) =>
    r.input === "执行" ? String(await r.permission({ title: "操作", kind: "delete", rawInput: {} })) : "普通聊天";
  emit("A", "ask", "执行");
  await until(() => sent.length === 1);
  emit("A", "unrelated", "y", "another-message");
  await until(() => sent.length === 2);
  assert.match(sent[1].text, /引用无效/);
  emit("A", "plain", "y");
  assert.equal(pending().length, 1);
  const [approval] = pending();
  await core.decide(approval.id, false, approval.hash, approval.revision);
  await idle(core);
  assert.equal(core.s.messages("main").at(-1)?.text, "普通聊天");
});

for (const allow of [true, false]) {
  test(`QQ ${allow ? "approval" : "denial"} belongs to the original account and applies once`, async (ctx) => {
    const { core, emit, pending, sent } = await setup(ctx);
    core.runtime.run = async (r) =>
      (await r.permission({ title: "操作", kind: "delete", rawInput: {} })) ? "继续" : "停止";
    emit("A", "ask", "执行");
    await until(() => sent.length === 1);
    assert.match(sent[0].text, /是否批准.*引用.*y.*n/);
    const command = allow ? "Y" : "n";
    emit("B", "wrong", command, "quote-1");
    await until(() => sent.length === 2);
    assert.equal(pending().length, 1);
    assert.match(sent[1].text, /无效/);
    emit("A", "answer", command, "quote-1");
    emit("A", "answer", command, "quote-1");
    await idle(core);
    await until(() => sent.length === 4);
    const outcome = sent.find((m) => m.text === (allow ? "继续" : "停止"));
    assert.ok(outcome);
    assert.equal(outcome.msgId, "answer");
    assert.equal(outcome.passive, true);
    emit("A", "replay", command, "quote-1");
    await until(() => sent.length === 5);
    assert.match(sent[4].text, /失效/);
    assert.equal(
      core.s.messages("main").filter((m) => m.role === "user").length,
      1,
    );
  });
}

test("QQ sends the assistant's batch report to the delegating account after the reply window", async (ctx) => {
  const { core } = fixture(ctx);
  const transport = new FakeTransport();
  let now = Date.now();
  const qq = enableQq(core, transport, {
    allowedUsers: ["A", "B"],
    now: () => now,
  });
  core.channels.qq = qq;
  await qq.start();
  core.runtime.run = async ({ context, tools }) => {
    if (context.reports) return "汇总完毕";
    if (tools.result_submit) {
      await tools.result_submit.call({ summary: "完成" });
      return "完成";
    }
    const msgId = core.s.messages("main").at(-1)?.id;
    const batchId = "batch_qq";
    for (const title of ["甲", "乙"])
      await core.tasks.create(
        "main",
        { title, goal: title, notify: "on_all_done" },
        { messageId: msgId, batchId },
      );
    core.scheduleDrain();
    return "已交办";
  };
  transport.emit({
    openid: "B",
    msgId: "delegate",
    text: "分头处理",
    receivedAt: now,
  });
  await idle(core);
  await until(() => transport.sent.length === 1);
  now += 61 * 60 * 1000;
  await core.poll();
  await idle(core);
  await until(() => transport.sent.length === 2);
  const report = transport.sent[1];
  assert.equal(report.text, "汇总完毕");
  assert.equal(report.openid, "B");
  assert.equal(report.passive, false);
  assert.equal(report.msgId, undefined);
});

test("QQ approval reply grants 4 new passive replies for subsequent approvals and long output", async (ctx) => {
  const { core, emit, sent } = await setup(ctx);
  core.runtime.run = async (request) => {
    for (let step = 1; step <= 2; step++) {
      const ok = await request.permission({
        title: `第 ${step} 步操作`,
        kind: "delete",
        rawInput: { step },
      });
      if (!ok) return "已取消";
    }
    return ["第一段".repeat(450), "第二段".repeat(450), "第三段".repeat(450)].join("\n\n");
  };
  emit("A", "ask", "分步执行");
  await until(() => sent.length === 1);
  assert.equal(sent[0].msgId, "ask");
  assert.equal(sent[0].msgSeq, 1);
  assert.match(sent[0].text, /第 1 步操作/);

  emit("A", "answer-1", "y", "quote-1");
  await until(() => sent.length === 3);
  const secondReminder = sent.find((m) => m.text.includes("第 2 步操作"))!;
  assert.ok(secondReminder);
  assert.equal(secondReminder.passive, true);
  assert.equal(secondReminder.msgId, "answer-1");
  const secondQuote = "quote-" + (sent.indexOf(secondReminder) + 1);

  emit("A", "answer-2", "y", secondQuote);
  await idle(core);
  await until(() => sent.filter((m) => m.msgId === "answer-2").length === 4);
  const onSecondAnswer = sent.filter((m) => m.msgId === "answer-2");
  assert.equal(onSecondAnswer.length, 4);
  assert.deepEqual(
    onSecondAnswer.map((m) => [m.passive, m.msgSeq]),
    [
      [true, 1],
      [true, 2],
      [true, 3],
      [true, 4],
    ],
  );
  assert.ok(onSecondAnswer.some((m) => m.text.includes("已批准")));
  assert.equal(
    onSecondAnswer.filter((m) => m.text.includes("段")).length,
    3,
  );
});
