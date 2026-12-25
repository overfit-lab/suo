import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { test } from "node:test";
import { action, slash } from "../packages/core/commands.ts";
import type { Suo } from "../packages/core/index.ts";
import type { TurnContext } from "../packages/context/assembly.ts";
import { uid } from "../packages/storage/index.ts";
import {
  cancelTriggeredRun,
  dispatchTask,
} from "../packages/tasks/triggers.ts";
import { fixture, idle, input } from "./fixture.ts";

function capture(core: Suo) {
  const calls: {
    backend: string;
    previous?: string;
    data: TurnContext;
    text: string;
  }[] = [];
  core.runtime.run = async ({ session, backend, context, input: text }) => {
    assert.ok(session);
    const { previous } = session;
    calls.push({
      backend,
      previous,
      data: previous ? session.delta : context,
      text,
    });
    if (text === "启动失败") throw Error(text);
    mkdirSync(session.directory, { recursive: true });
    session.opened(previous ?? `session-${text}`);
    if (text === "明确拒绝") throw Error(text);
    session.dispatching!();
    if (text === "缺少回执") throw Error(text);
    session.accepted!();
    if (text === "生成失败") throw Error(text);
    return `收到：${text}`;
  };
  return calls;
}

function send(core: Suo, backend: string, text: string) {
  core.conversations.change("main", { backend });
  return core.conversations.send("main", input(text));
}

test("each queued input uses its chosen backend and only receives completed history", async (ctx) => {
  const { core } = fixture(ctx);
  const calls = capture(core);
  send(core, "codex", "首条约束");
  send(core, "claude", "接手");
  send(core, "claude", "继续");
  send(core, "codex", "返回");
  assert.equal(calls.length, 0);
  await idle(core);
  assert.deepEqual(
    calls.map((call) => call.backend),
    ["codex", "claude", "claude", "codex"],
  );
  assert.match(calls[1].data.handoff!, /收到：首条约束/);
  assert.doesNotMatch(calls[1].data.handoff!, /接手|继续|返回/);
  assert.equal(calls[2].previous, "session-接手");
  assert.equal(calls[2].data.handoff, undefined);
  assert.deepEqual(calls[2].data.history, []);
  assert.equal(calls[3].previous, undefined);
  assert.match(calls[3].data.handoff!, /收到：继续/);
});

test("a failed launch preserves the old handle; acceptance consumes the handoff even when the answer fails", async (ctx) => {
  const { core, restart } = fixture(ctx);
  capture(core);
  send(core, "codex", "开始");
  send(core, "claude", "启动失败");
  await idle(core);
  const reopened = await restart();
  const calls = capture(reopened);
  send(reopened, "codex", "回来");
  send(reopened, "claude", "明确拒绝");
  send(reopened, "claude", "生成失败");
  send(reopened, "claude", "接着说");
  await idle(reopened);
  assert.equal(calls[0].previous, "session-开始");
  assert.equal(calls[0].data.handoff, undefined);
  assert.match(calls[1].data.handoff!, /收到：回来/);
  assert.match(calls[2].data.handoff!, /收到：回来/);
  assert.equal(calls[3].previous, "session-明确拒绝");
  assert.equal(calls[3].data.handoff, undefined);
  assert.deepEqual(calls[3].data.history, []);
});

test("uncertain delivery blocks retry, survives restart and isolates subsequent input", async (ctx) => {
  const { core, restart } = fixture(ctx);
  capture(core);
  send(core, "codex", "已确认");
  send(core, "claude", "缺少回执");
  await idle(core);
  const reopened = await restart();
  const calls = capture(reopened);
  const error = reopened.s.messages("main").at(-1)!;
  await assert.rejects(
    () =>
      reopened.conversations.rewind("main", {
        mode: "retry",
        clientMessageId: uid(),
        messageId: error.id,
        lastMessageId: error.id,
      }),
    /核实/,
  );
  send(reopened, "claude", "核实之后的新请求");
  await idle(reopened);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].previous, undefined);
  assert.match(calls[0].data.handoff!, /已确认/);
  assert.doesNotMatch(calls[0].data.handoff!, /缺少回执/);
});

test("handoff keeps constraints, results and tool evidence within a fixed budget; clear keeps searchable originals", async (ctx) => {
  const { core } = fixture(ctx);
  const calls = capture(core);
  send(core, "codex", "只能使用本地资料");
  await idle(core);
  const { s } = core;
  const runId = s.messages("main").at(-1)!.meta.runId;
  s.tx(() => {
    for (let index = 0; index < 300; index++) {
      s.add("main", "system", "记录".repeat(140));
      s.put("operation", {
        conversationId: "main",
        runId,
        title: "read",
        subject: `项目-${index}`,
        status: "completed",
        receipt: { bytes: 123 },
        arguments: "私有参数",
      });
    }
    s.add("main", "system", "内部命令", { command: true });
  });
  send(core, "claude", "下一步");
  await idle(core);
  const reference = calls[1].data.handoff!;
  assert.ok(reference.length <= 36000);
  assert.match(reference, /收到：只能使用本地资料/);
  assert.match(reference, /项目-299/);
  assert.doesNotMatch(reference, /内部命令|私有参数|下一步/);
  await slash(core, "main", "/clear");
  send(core, "claude", "另起话题");
  await idle(core);
  assert.equal(calls[2].previous, undefined);
  assert.deepEqual(calls[2].data.history, []);
  assert.equal(calls[2].data.handoff, undefined);
  assert.ok(s.search("只能使用本地资料").length);
});

test("fork materials are scoped to the selection and never grow with later messages", (ctx) => {
  const {
    core: { s, conversations: chats },
  } = fixture(ctx);
  const selected = s.add("main", "user", "选中的约束");
  s.add("main", "assistant", "其他材料");
  const fork = chats.new({
    forkFrom: { conversationId: "main", messageIds: [selected.id] },
  });
  const blank = chats.new({ forkFrom: { conversationId: "main" } });
  const pending = chats.send("main", input("排队中"));
  assert.throws(() =>
    chats.new({
      forkFrom: { conversationId: "main", messageIds: [pending.messageId] },
    }),
  );
  s.add("main", "assistant", "后来的回复");
  assert.equal(chats.seed(blank.id), undefined);
  assert.match(chats.seed(fork.id)!.text, /选中的约束/);
  assert.doesNotMatch(chats.seed(fork.id)!.text, /其他材料|排队中|后来的回复/);
});

test("a scheduled trigger atomically creates one run and one blank fork, including across restart", async (ctx) => {
  const { core, restart } = fixture(ctx);
  const request = {
    trigger: { kind: "recurring", sourceId: "weekly" },
    triggerId: "one",
    target: "new",
    goal: "第一周",
  } as const;
  const first = dispatchTask(core, "main", request);
  const reopened = await restart();
  reopened.runtime.run = async (request) => `完成：${request.input}`;
  const repeated = dispatchTask(reopened, "main", request);
  assert.equal(repeated.id, first.id);
  assert.equal(repeated.conversationId, first.conversationId);
  const next = dispatchTask(reopened, "main", {
    ...request,
    triggerId: "two",
    goal: "第二周",
  });
  assert.equal(next.taskId, first.taskId);
  assert.notEqual(first.conversationId, next.conversationId);
  cancelTriggeredRun(reopened, next.id);
  await idle(reopened);
  const { s, conversations: chats } = reopened;
  assert.equal(s.need(first.id).status, "completed");
  assert.equal(s.need(next.id).status, "cancelled");
  assert.equal(s.need(first.id).result, "完成：第一周");
  assert.equal(chats.seed(first.conversationId), undefined);
  chats.send(first.conversationId, input("自由追问"));
  await idle(reopened);
  assert.equal(s.need(first.id).result, "完成：第一周");
  assert.equal(s.messages(first.conversationId).length, 4);
  assert.equal(dispatchTask(reopened, "main", request).id, first.id);
});

test("a one-off schedule opens a fresh conversation and delivers its result once", async (ctx) => {
  const { core } = fixture(ctx);
  const { s } = core;
  s.add("main", "user", "来源对话材料");
  const due = Date.now() + 5000;
  await action(core, "main", "remind", {
    title: "查收文件",
    scheduleKind: "task",
    target: "new",
    repeat: "once",
    at: due,
  });
  core.runtime.run = async (request) => {
    assert.doesNotMatch(JSON.stringify(request.context), /来源对话材料/);
    return "收到两个文件";
  };
  await core.poll(due + 100);
  await idle(core);
  await core.poll(due + 200);
  await core.poll(due + 300);
  const [task] = s.all("task", "main");
  assert.equal(task.trigger.kind, "once");
  assert.equal(task.status, "completed");
  assert.notEqual(task.lastConversationId, "main");
  assert.equal(
    s.messages(task.lastConversationId).at(-1)?.text,
    "收到两个文件",
  );
  assert.equal(
    s.all("inbox", "main").filter((row) => row.body === "收到两个文件").length,
    1,
  );
});

test("manual task forks keep their instructions and results together, separate from the source", async (ctx) => {
  const { core } = fixture(ctx);
  const task = core.task("main", "整理资料", {
    auto: true,
    target: "new",
    notify: "note",
  });
  assert.notEqual(task.conversationId, "main");
  assert.equal(core.s.need(task.conversationId).parentId, "main");
  core.runtime.run = async ({ tools }) => {
    await tools.result_submit.call({ summary: "已整理", files: [] });
    return "已整理";
  };
  await core.background(task);
  assert.deepEqual(
    core.s.messages(task.conversationId).map((row) => row.text),
    ["整理资料", "已整理"],
  );
  assert.equal(core.s.need(task.id).status, "completed");
  await core.poll();
  assert.ok(core.s.all("inbox", "main").some((row) => row.body === "已整理"));
});

test("clearing the source closes the return path for outstanding delegated replies", async (ctx) => {
  const { core } = fixture(ctx);
  const child = core.conversations.new({
    forkFrom: { conversationId: "main" },
  });
  core.conversations.send(child.id, input("请核实旧事项"), "delegate");
  await slash(core, "main", "/clear");
  core.runtime.run = async () => "迟到的旧结果";
  await idle(core);
  await core.poll();
  assert.equal(core.s.messages(child.id).at(-1)?.text, "迟到的旧结果");
  assert.ok(
    core.s.all("inbox", "main").every((row) => row.body !== "迟到的旧结果"),
  );
});

test("cancelling one triggered run leaves every other input on the shared queue intact", async (ctx) => {
  const { core } = fixture(ctx);
  const request = {
    trigger: { kind: "event", sourceId: "reminder" },
    triggerId: "one",
    target: "current",
    goal: "第一个请求",
  } as const;
  const first = dispatchTask(core, "main", request);
  const user = core.conversations.send("main", input("普通提问"));
  const second = dispatchTask(core, "main", {
    ...request,
    triggerId: "two",
    goal: "第二个请求",
  });
  core.stopTurn("main", first.id);
  await idle(core);
  assert.equal(core.s.msg(user.messageId).status, "done");
  assert.equal(core.s.need(first.id).status, "cancelled");
  assert.equal(core.s.need(second.id).status, "completed");
  assert.equal(core.s.need(first.taskId).runId, second.id);
});
