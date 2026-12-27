import { test } from "node:test";
import assert from "node:assert/strict";
import { fixture, idle, input } from "./fixture.ts";
import { intend } from "../packages/autonomy/index.ts";
import { replay } from "../packages/behavior/replay.ts";
import { uid } from "../packages/storage/index.ts";
import { registry, runContext } from "./tools.ts";

test("an idle chat starts its turn synchronously on submit and queues follow-ups while busy", async (ctx) => {
  const { core } = fixture(ctx);
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  core.runtime.run = async () => {
    started.resolve();
    await release.promise;
    return "完成";
  };
  const clientMessageId = uid();
  const ack = core.submit("main", { text: "立即显示", clientMessageId }, "web");
  assert.equal(core.live.size, 1);
  assert.equal(ack.delivery, "running");
  assert.ok(ack.runId);
  assert.equal(ack.message.id, ack.messageId);
  assert.equal(ack.message.text, "立即显示");
  assert.equal(ack.message.status, "running");
  assert.equal(ack.message.meta.clientMessageId, clientMessageId);
  const queued = core.submit(
    "main",
    { text: "排队消息", clientMessageId: uid() },
    "web",
  );
  assert.equal(queued.delivery, "queued");
  assert.equal(queued.message.status, "queued");
  await started.promise;
  release.resolve();
  await idle(core);
  assert.equal(core.s.msg(ack.messageId).status, "done");
  assert.equal(core.s.msg(queued.messageId).status, "done");
});

test("the tree can consume messages, delegated requests and dispatched work without invoking a model", async (ctx) => {
  const { core } = fixture(ctx);
  const { s, tree } = core;
  let calls = 0;
  core.runtime.run = async () => {
    calls++;
    return "reply";
  };
  for (const on of ["message.received", "agent.requested", "task.dispatched"])
    tree.save("main", on, { on, root: { type: "nothing" } });
  const task = core.task("main", "汇总", { auto: true });
  core.conversations.send("main", input("hello"));
  core.conversations.send("main", input("auto"), "automation");
  await idle(core);
  assert.equal(calls, 0);
  assert.equal(s.need(task.id).status, "needs_review");
  assert.deepEqual(
    s.messages("main").map((m) => m.role),
    ["user", "user"],
  );
  assert.equal(s.all("execution").length, 3);
});

test("agents can define local behavior while the owner controls wider scope and existing guard rules", async (ctx) => {
  const { core } = fixture(ctx);
  const other = core.conversations.new({});
  const spec = { on: "message.received", root: { type: "nothing" } };
  const local = core.tree.save(
    "main",
    "local",
    spec,
    undefined,
    undefined,
    false,
  );
  assert.ok(core.tree.rules().some((r) => r.id === local.id));
  const guard = core.tree.save("main", "guard", {
    on: "agent_run",
    phase: "before_action",
    root: { type: "stop" },
  });
  assert.throws(() =>
    core.tree.save("main", "edit", spec, guard.id, guard.revision, false),
  );
  await assert.rejects(
    core.checkAction(
      runContext(core, "main", uid()),
      "agent_run",
      {},
      new AbortController().signal,
    ),
  );
});

test("queued input sees the preceding reply and excludes future requests even under a long queue", async (ctx) => {
  const { core } = fixture(ctx);
  const { s, conversations: chats } = core;
  const first = chats.send("main", input("first"));
  const second = chats.send("main", input("second"));
  for (let n = 0; n < 30; n++) chats.send("main", input(`future ${n}`));
  core.runtime.run = async (req) => "reply to " + req.input;
  await core.turn(s.msg(first.messageId));
  assert.deepEqual(
    chats.context(s.msg(second.messageId)).history?.map((m) => m.text),
    ["first", "reply to first"],
  );
});

test("steering is consumed once, returns to the queue when unused, and obeys matching rules", async (ctx) => {
  const { core } = fixture(ctx);
  const { s } = core;
  const calls: string[] = [];
  const received: string[] = [];
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  core.runtime.run = async (req) => {
    calls.push(req.input);
    if (calls.length === 1) {
      req.onSteer?.((text, take) => {
        received.push(text);
        if (text === "追加") take();
      });
      started.resolve();
      await release.promise;
    }
    return "完成";
  };
  core.submit("main", input("开始"), "web");
  await started.promise;
  const steer = { ...input("追加"), mode: "steer" };
  const ack = core.submit("main", steer, "web");
  assert.equal(core.submit("main", steer, "web").messageId, ack.messageId);
  core.submit("main", { ...input("下一轮"), mode: "steer" }, "web");
  core.tree.save("main", "拦截", {
    on: "message.received",
    root: {
      type: "sequence",
      children: [
        { type: "condition", path: "event.text", op: "eq", value: "拦截" },
        { type: "nothing" },
      ],
    },
  });
  const guarded = core.submit(
    "main",
    { ...input("拦截"), mode: "steer" },
    "web",
  );
  release.resolve();
  await idle(core);
  assert.equal(guarded.delivery, "queued");
  assert.deepEqual(received, ["追加", "下一轮"]);
  assert.deepEqual(calls, ["开始", "下一轮"]);
  assert.equal(s.msg(ack.messageId).status, "done");
});

test("a persisted outcome reaches a rule once after restart, replay only compares decisions", async (ctx) => {
  const { core, restart } = fixture(ctx);
  const spec = {
    on: "action.completed",
    root: { type: "remind", template: "已执行 {{action.name}}" },
  };
  core.tree.save("main", "操作完成", spec);
  await registry(
    core,
    "main",
    uid(),
    new AbortController().signal,
  ).status_get.call({});
  const next = await restart();
  await next.poll();
  await next.poll();
  const { s } = next;
  assert.equal(s.all("inbox").length, 1);
  assert.match(s.all("inbox")[0].body, /status_get/);
  const cursor = s.cursor();
  assert.deepEqual(replay(s, "main", spec), {
    total: 1,
    matched: 1,
    unknown: 0,
    agreed: 1,
  });
  assert.equal(s.cursor(), cursor);
});

test("quiet hours and the autonomous budget defer follow-ups while scheduled notices stay punctual", async (ctx) => {
  const { core } = fixture(ctx);
  const { s } = core;
  const now = Date.now() + 60000;
  const prefs = (quiet: string, dailyAutonomous: number) =>
    s.patch("preferences", {
      values: { ...s.prefs(), timezone: "UTC", quiet, dailyAutonomous },
    });
  const follow = intend(s, "main", { title: "跟进", on: "memory.confirmed" });
  core.memory.add("main", { content: "周三评审" });
  core.schedule("main", "预定提醒", now);
  const stamp = new Date(now).toISOString().slice(11, 16);
  prefs(stamp + "-" + new Date(now + 60000).toISOString().slice(11, 16), 1);
  await core.poll(now);
  assert.equal(s.need(follow.id).status, "due");
  assert.equal(s.all("inbox")[0].title, "预定提醒");
  prefs("00:00-00:00", 0);
  await core.poll(now);
  assert.equal(s.need(follow.id).status, "due");
  prefs("00:00-00:00", 1);
  await core.poll(now);
  await core.poll(now);
  await idle(core);
  assert.equal(s.need(follow.id).status, "fired");
  assert.equal(s.usage.all().length, 1);
});

test("due work survives more than 5000 newer schedules", async (ctx) => {
  const { core } = fixture(ctx);
  const now = Date.now() + 60000;
  core.schedule("main", "最早到期", now);
  core.s.tx(() => {
    for (let i = 0; i < 5001; i++)
      core.s.put("schedule", {
        title: "其他",
        chat: "main",
        at: now + 10000,
        status: "active",
      });
  });
  await core.poll(now);
  await core.poll(now);
  assert.deepEqual(
    core.s.all("inbox").map((m) => m.title),
    ["最早到期"],
  );
});

test("checkpoint recovery resumes isolated reading and holds tasks with side effects for review", async (ctx) => {
  const { core, restart } = fixture(ctx);
  const { s } = core;
  async function interrupt(write: boolean) {
    const task = core.task("main", "整理");
    const attempt = s.put("attempt", {
      taskId: task.id,
      chat: "main",
      status: "running",
    });
    s.patch(task.id, { status: "running", runId: attempt.id });
    const tools = registry(
      core,
      "main",
      attempt.id,
      new AbortController().signal,
      { worker: task },
    );
    const receipt = await tools.progress_report.call({
      progress: "已读资料",
      next: "生成汇总",
    });
    assert.deepEqual(receipt.checkpoint, {
      completed: "已读资料",
      next: "生成汇总",
    });
    if (write)
      await tools.artifact_create.call({ title: "data.csv", content: "id\n1" });
    return task.id;
  }
  const safe = await interrupt(false);
  const review = await interrupt(true);
  const next = await restart();
  assert.equal(next.s.need(safe).status, "queued");
  assert.equal(next.s.need(review).status, "needs_review");
  let checkpoint;
  next.runtime.run = async (req) => {
    checkpoint = req.context.checkpoint;
    return "已汇总";
  };
  await idle(next);
  assert.deepEqual(checkpoint, { completed: "已读资料", next: "生成汇总" });
  assert.throws(() => next.controlTask(review, "resume"));
  next.controlTask(review, "resume", { confirmed: true });
  assert.equal(next.s.need(review).status, "queued");
});

test("a rule passes its requested work to the model and an event stays consumed through rule edits", async (ctx) => {
  const { core } = fixture(ctx);
  const { s, tree } = core;
  tree.save("main", "交给助手", {
    on: "message.received",
    root: { type: "agent", reason: "只列出差异" },
  });
  core.runtime.run = async (req) => req.context.instructions!;
  core.conversations.send("main", input("比较两个方案"));
  await idle(core);
  assert.equal(s.messages("main").at(-1)?.text, "只列出差异");
  const event = { kind: "example.created", id: uid() };
  const rule = tree.save("main", "记录", {
    on: event.kind,
    root: { type: "remind", template: "第一次" },
  });
  await core.fire("main", event);
  tree.save(
    "main",
    "记录",
    { on: event.kind, root: { type: "remind", template: "第二次" } },
    rule.id,
    s.need(rule.id).revision,
  );
  await core.fire("main", event);
  assert.equal(s.all("inbox").length, 1);
});
