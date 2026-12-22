import { test } from "node:test";
import { once } from "node:events";
import assert from "node:assert/strict";
import { setImmediate as tick } from "node:timers/promises";
import { fixture, idle, input } from "./fixture.ts";
import { backend, reply, type Payload } from "./chatStream.ts";
import { action, slash } from "../packages/core/commands.ts";
import type { Request as Turn } from "../packages/runtimes/index.ts";

test(
  "Pi dispatch releases the conversation before the worker finishes and reports once",
  { timeout: 10000 },
  async (ctx) => {
    const { core } = fixture(ctx);
    core.s.patch("main", { backend });
    core.runtime.setKey("opencode-go", "fixture");
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const requests: Payload[] = [];
    const original = globalThis.fetch;
    ctx.after(() => {
      globalThis.fetch = original;
    });
    globalThis.fetch = async (url, init) => {
      const body = (await new Request(url, init).json()) as Payload;
      requests.push(body);
      const names = body.tools?.map((tool) => tool.function.name) ?? [];
      if (names.includes("result_submit")) {
        started.resolve();
        await release.promise;
        if (body.messages.at(-1)?.role === "tool") return reply("完成");
        return reply([
          { name: "result_submit", args: { summary: "查到 27 条" } },
        ]);
      }
      if (requests.length === 1)
        return reply([
          { name: "time_get" },
          {
            name: "create_task",
            args: {
              title: "查资料",
              goal: "查公开资料",
              capability: { web: true },
            },
          },
        ]);
      if (!names.includes("create_task")) return reply("共 27 条");
      return reply(
        body.messages.at(-1)?.role === "tool"
          ? "资料查好后我会汇报"
          : "可以继续聊",
      );
    };
    try {
      const first = core.submit("main", input("查资料"), "web");
      await started.promise;
      await ctx.waitFor(() =>
        assert.equal(core.s.msg(first.messageId).status, "done"),
      );
      assert.equal(core.s.messages("main").at(-1)?.text, "资料查好后我会汇报");
      const tools = requests[0].tools!.map((tool) => tool.function.name);
      assert.ok(tools.includes("create_task") && tools.includes("tool_search"));
      for (const name of ["bash", "web_search", "codemode"])
        assert.ok(tools.includes(name));
      assert.ok(
        requests.some(
          (request) =>
            request.tools?.some((t) => t.function.name === "result_submit") &&
            request.tools.some((t) => t.function.name === "web_search"),
        ),
      );
      const second = core.submit("main", input("还在吗"), "cli");
      await ctx.waitFor(() =>
        assert.equal(core.s.msg(second.messageId).status, "done"),
      );
      assert.equal(core.s.messages("main").at(-1)?.text, "可以继续聊");
      assert.equal(core.s.all("task")[0].status, "running");
    } finally {
      release.resolve();
    }
    await idle(core);
    await core.poll();
    await idle(core);
    await core.poll();
    assert.equal(core.s.messages("main").at(-1)?.text, "共 27 条");
    assert.equal(
      requests.filter(
        (request) =>
            !request.tools?.some((t) =>
              ["create_task", "result_submit"].includes(t.function.name),
            ),
      ).length,
      1,
    );
    assert.match(requests.at(-1)!.messages.at(-1)!.content, /查到 27 条/);
  },
);

test("an active worker receives a new instruction once while a sibling can be cancelled independently", async (ctx) => {
  const { core } = fixture(ctx);
  const first = core.task("main", "首项", { auto: true });
  const other = core.task("main", "另项", { auto: true });
  const updates: string[] = [];
  const release = Promise.withResolvers<void>();
  core.runtime.run = async (request) => {
    if (request.tools.task_send) {
      await request.tools.task_send.call({ id: first.id, note: "也核对终端" });
      await request.tools.task_cancel.call({ id: other.id });
      return "已补充";
    }
    request.onSteer?.((text, take) => {
      updates.push(text);
      take();
    });
    await release.promise;
    request.signal.throwIfAborted();
    await request.tools.result_submit.call({ summary: "已核对" });
    return "完成";
  };
  core.drain();
  await tick();
  try {
    await assert.rejects(
      action(core, core.conversations.new({}).id, "task.control", {
        id: first.id,
        operation: "send",
        note: "越界",
      }),
      /本对话/,
    );
    core.submit("main", input("补充"), "web");
    await tick();
    assert.equal(core.s.need(other.id).status, "cancelled");
    assert.deepEqual(updates, ["也核对终端"]);
  } finally {
    release.resolve();
  }
  await idle(core);
  assert.equal(core.s.need(first.id).attempt, 1);
  assert.equal(core.s.need(first.id).result, "已核对");
});

test("a late instruction survives a worker finishing without reading it", async (ctx) => {
  const { core } = fixture(ctx);
  const task = core.task("main", "核对", { auto: true });
  const calls: Turn[] = [];
  core.runtime.run = async (request) => {
    calls.push(request);
    const summary = calls.length === 1 ? "已检查网页" : "已检查终端";
    await request.tools.result_submit.call({ summary });
    if (calls.length === 1)
      await slash(core, "main", `/task send ${task.id} 加上终端`);
    return summary;
  };
  await idle(core);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].input, "Follow-up requirement: 加上终端");
  assert.equal(calls[1].context.previousGoal, "核对");
  assert.equal(calls[1].context.previousResult, "已检查网页");
  assert.equal(core.s.need(task.id).result, "已检查终端");
});

test("sub chats report as a batch and independent chats keep their results", async (ctx) => {
  const { core } = fixture(ctx);
  const original = core.runtime.run;
  const reports: Turn[] = [];
  core.runtime.run = async (request) => {
    if (request.context.reports) {
      reports.push(request);
      return "汇总完毕";
    }
    if (!request.tools.create_task) {
      if (request.tools.result_submit) {
        await request.tools.result_submit.call({ summary: request.input });
      }
      return request.input;
    }
    for (const [title, notify] of [
      ["甲", "on_all_done"],
      ["乙", "on_all_done"],
      ["丙", "none"],
    ])
      await request.tools.create_task.call({ title, notify, goal: title });
    return "已交办";
  };
  core.submit("main", input("分头处理"), "web");
  await idle(core);
  await core.poll();
  await idle(core);
  const tasks = core.s.all("task");
  assert.equal(tasks.length, 3);
  for (const task of tasks) assert.equal(task.result, task.title);
  assert.equal(reports.length, 1);
  assert.deepEqual(reports[0].context.reports?.map((row) => row.title).sort(), [
    "乙",
    "甲",
  ]);
});

test("a batch reports after all siblings settle across restart", async (ctx) => {
  const { core, restart } = fixture(ctx);
  const tasks = ["甲", "乙"].map((title) =>
    core.task("main", title, {
      auto: true,
      batchId: "group",
      notify: "on_all_done",
    }),
  );
  await core.background(tasks[0]);
  await core.poll();
  assert.equal(core.s.queue().length, 0);
  await idle(core);
  const next = await restart();
  const reports: Turn[] = [];
  next.runtime.run = async (request) => {
    reports.push(request);
    return "合并汇报";
  };
  await next.poll();
  await idle(next);
  await next.poll();
  assert.equal(reports.length, 1);
  assert.deepEqual(reports[0].context.reports?.map((row) => row.title).sort(), [
    "乙",
    "甲",
  ]);
});

test("a question can resume its task before a stale report is sent, and note and none stay quiet", async (ctx) => {
  const { core } = fixture(ctx);
  const task = core.task("main", "确认", { auto: true });
  const reports: Turn[] = [];
  core.runtime.run = async (request) => {
    if (request.context.reports) {
      reports.push(request);
      return "回报";
    }
    if (request.input === "确认")
      await request.tools.input_request.call({ question: "哪个平台" });
    else await request.tools.result_submit.call({ summary: request.input });
    return "完成";
  };
  await idle(core);
  await core.poll();
  await slash(core, "main", `/task send ${task.id} 终端`);
  for (const notify of ["note", "none"])
    core.task("main", notify, { auto: true, notify });
  await idle(core);
  await core.poll();
  await idle(core);
  assert.equal(reports.length, 1);
  assert.match(reports[0].context.reports![0].result, /终端/);
  assert.equal(core.s.need(task.id).question, null);
  assert.ok(
    !core.s.messages("main").some((message) => message.text.includes("none")),
  );
});

test("steering carries attachments and queued messages can be edited and steered without stopping active turns", async (ctx) => {
  const { core } = fixture(ctx);
  const file = core.conversations.file("main", "资料.txt", Buffer.from("内容"));
  const worker = core.task("main", "后台工作", { auto: true });
  const release = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  const turns: string[] = [];
  let update = "";
  core.runtime.run = async (request) => {
    if (request.tools.result_submit) {
      await release.promise;
      await request.tools.result_submit.call({ summary: "完成" });
      return "完成";
    }
    turns.push(request.input);
    if (turns.length === 1) {
      request.onSteer?.((text, take) => {
        update = text;
        take();
      });
      started.resolve();
      await release.promise;
    }
    return request.input;
  };
  const active = core.submit("main", input("开始"), "web");
  try {
    await started.promise;
    const note = core.submit(
      "main",
      { ...input("参照附件"), attachmentIds: [file.id] },
      "web",
    );
    assert.equal(core.s.msg(note.messageId).status, "done");
    assert.ok(update.includes(file.id) && update.includes(file.title));
    core.submit("main", { ...input("排队"), mode: "queue" }, "cli");
    const { messageId: id } = core.submit(
      "main",
      { ...input("修改前"), mode: "queue" },
      "web",
    );
    await action(core, "main", "queue", { id, text: "优先" });
    await action(core, "main", "queue", { id, steer: true });
    assert.equal(core.s.msg(id).status, "done");
    assert.equal(update, "优先");
    assert.equal(core.s.msg(active.messageId).status, "running");
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(core.s.need(worker.id).status, "running");
  } finally {
    release.resolve();
  }
  await idle(core);
  assert.deepEqual(turns, ["开始", "排队"]);
  assert.equal(core.s.msg(active.messageId).status, "done");
  assert.equal(core.s.need(worker.id).status, "completed");
});

test("a failed worker is reported when the last queued sibling is cancelled", async (ctx) => {
  const { core } = fixture(ctx);
  const options = { auto: true, batchId: "batch", notify: "on_all_done" };
  const first = core.task("main", "失败", options);
  const last = core.task("main", "等待", options);
  const reports: Turn[] = [];
  core.runtime.run = async (request) => {
    if (request.tools.result_submit) throw new Error("资料缺失");
    reports.push(request);
    return "请补充资料";
  };
  await core.background(first);
  core.controlTask(last.id, "cancel");
  await core.poll();
  await idle(core);
  assert.equal(reports.length, 1);
  assert.deepEqual(
    reports[0].context.reports?.map((row) => row.status).sort(),
    ["cancelled", "failed"],
  );
});
