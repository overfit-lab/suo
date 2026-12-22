import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { action } from "../packages/core/commands.ts";
import { registry } from "../packages/tools/index.ts";
import {
  invalidateProjectSessions,
  invalidateSessions,
} from "../packages/runtimes/session.ts";
import { reportsFor } from "../packages/tasks/reports.ts";
import { uid } from "../packages/storage/index.ts";
import { fixture, idle } from "./fixture.ts";
import { backend, reply, type Payload } from "./chatStream.ts";

test("delegate and review tool schemas omit budget", (t) => {
  const { core } = fixture(t);
  const tools = registry(core, "main", uid(), t.signal);
  for (const name of ["delegate", "review"] as const) {
    const schema = tools[name].parameters as {
      properties?: Record<string, unknown>;
    };
    assert.equal(schema.properties?.budget, undefined, `${name} exposed budget`);
  }
});

test(
  "global tokens and cost quotas pause background tasks, notify the main agent, and allow continuing with agent_send",
  { timeout: 15000 },
  async (t) => {
    const { core } = fixture(t);
    core.runtime.setKey("opencode-go", "fixture");
    core.s.patch("main", { backend });
    await action(core, "main", "config", { values: { tokens: "15" } });

    const requests: Payload[] = [];
    const original = globalThis.fetch;
    t.after(() => {
      globalThis.fetch = original;
    });
    globalThis.fetch = async (url, init) => {
      const request = (await new Request(url, init).json()) as Payload;
      requests.push(request);
      if (requests.length === 1)
        return reply(
          [{ name: "progress_report", args: { progress: "已完成一半", next: "汇总结果" } }],
          60,
        );
      return reply([{ name: "result_submit", args: { summary: "全部完成" } }], 20);
    };

    const task = core.task("main", "检查配置", {
      auto: true,
      delegated: true,
      notify: "on_done",
    });
    await core.background(task);
    const paused = core.s.need(task.id);
    assert.equal(paused.status, "budget_exhausted", paused.error);
    assert.ok(
      core.s.all("nativeSession").some((r) => r.taskId === task.id),
      "worker session should be preserved after global token quota pause",
    );

    await core.poll();
    const queued = core.s.queue().filter((m) => m.meta.taskReport);
    assert.equal(queued.length, 1);
    const report = reportsFor(core.s, "main", queued[0].meta.taskReport)[0];
    assert.equal(report.status, "budget_exhausted");
    assert.equal(report.progress, "已完成一半");
    assert.equal(report.next, "汇总结果");
    assert.ok(
      core.s.all("inbox").some((item) => item.task === task.id),
      "paused task should create an inbox notice",
    );

    const caller = registry(core, "main", uid(), t.signal);
    await caller.agent_send.call({ id: task.id, note: "请汇总并完成" });
    await idle(core);
    assert.equal(core.s.need(task.id).status, "completed");
    assert.equal(core.s.need(task.id).result, "全部完成");

    // Global cost quota also pauses as cost_exhausted and remains continuable
    await action(core, "main", "config", { values: { tokens: "", cost: "0.01" } });
    const costTask = core.task("main", "费用检查", { auto: true });
    core.runtime.run = async (req) => {
      req.budget!.request();
      req.budget!.record({
        input: 10,
        output: 10,
        cacheRead: 0,
        cacheWrite: 0,
        cost: { total: 0.02 },
      });
      req.budget!.request();
      return "unreachable";
    };
    await core.background(costTask);
    assert.equal(core.s.need(costTask.id).status, "cost_exhausted");
    core.controlTask(costTask.id, "continue", { note: "继续收尾" });
    assert.equal(core.s.need(costTask.id).status, "queued");
  },
);

test(
  "Pi preserves worker session across wall_time_exhausted and reuses attempt 1 tool results",
  { timeout: 15000 },
  async (t) => {
    const { core } = fixture(t);
    core.runtime.setKey("opencode-go", "fixture");
    core.s.patch("main", { backend });

    const requests: Payload[] = [];
    let fileId = "";
    const original = globalThis.fetch;
    t.after(() => {
      globalThis.fetch = original;
    });
    globalThis.fetch = async (url, init) => {
      const request = (await new Request(url, init).json()) as Payload;
      requests.push(request);
      if (requests.length === 1)
        return reply([
          {
            name: "artifact_create",
            args: { title: "证据.txt", content: "第一轮线索" },
          },
        ]);
      if (requests.length === 2) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 1500);
          init?.signal?.addEventListener(
            "abort",
            () => {
              clearTimeout(timer);
              resolve();
            },
            { once: true },
          );
        });
        return reply("late response");
      }
      return reply([{ name: "result_submit", args: { summary: "已复用会话" } }]);
    };

    const task = core.task("main", "限时核查", {
      auto: true,
      delegated: true,
      budget: { seconds: 0.25 },
    });
    await core.background(task);
    const paused = core.s.need(task.id);
    assert.equal(paused.status, "wall_time_exhausted", paused.error);
    fileId = paused.artifacts[0];
    assert.ok(fileId, "expected artifact created during attempt 1");
    await t.waitFor(() =>
      assert.ok(
        core.s.all("nativeSession").some((r) => r.taskId === task.id),
        "worker session must survive wall_time_exhausted abort race",
      ),
    );

    core.s.patch(task.id, { budget: { seconds: 10 } });
    core.controlTask(task.id, "continue", { note: "接着汇报" });
    await idle(core);
    const done = core.s.need(task.id);
    assert.equal(done.status, "completed", done.error);
    assert.equal(done.result, "已复用会话");
    const resumedRequest = requests[2];
    assert.ok(resumedRequest, "expected resumed model request");
    assert.ok(
      resumedRequest.messages.some(
        (m) => m.role === "tool" && m.content.includes(fileId),
      ),
      "attempt 2 should reuse tool results from attempt 1",
    );
  },
);

test("main chat session invalidation keeps worker sessions while task cancel and project invalidation remove them", async (t) => {
  const { core } = fixture(t);
  const directory = mkdtempSync(join(tmpdir(), "suo-worker-session-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const project = await action(core, "main", "project.add", {
    title: "测试项目",
    directory,
    confirmed: true,
  });
  const mainSession = core.s.put("nativeSession", {
    chat: "main",
    backend,
    sessionId: "main-1",
    folder: "session_00000000000000000001",
    policy: "p",
  });
  const task = core.task("main", "子任务", {
    auto: false,
    projectId: project.id,
    access: { workspace: "read" },
  });
  const workerSessionRecord = core.s.put("nativeSession", {
    chat: "main",
    taskId: task.id,
    backend,
    sessionId: "worker-1",
    folder: "session_00000000000000000002",
    policy: "p",
  });
  const otherTask = core.task("main", "项目任务", {
    auto: false,
    projectId: project.id,
    access: { workspace: "read" },
  });
  const otherWorkerSession = core.s.put("nativeSession", {
    chat: "main",
    taskId: otherTask.id,
    backend,
    sessionId: "worker-2",
    folder: "session_00000000000000000003",
    policy: "p",
  });

  invalidateSessions(core.s, "main");
  assert.equal(core.s.get(mainSession.id), undefined);
  assert.ok(core.s.get(workerSessionRecord.id));
  assert.ok(core.s.get(otherWorkerSession.id));

  core.controlTask(task.id, "cancel");
  assert.equal(core.s.get(workerSessionRecord.id), undefined);
  assert.ok(core.s.get(otherWorkerSession.id));

  invalidateProjectSessions(core.s, project.id);
  assert.equal(core.s.get(otherWorkerSession.id), undefined);
});

test("orphaned child task escalates to main agent on limit pause and completion", async (t) => {
  const { core } = fixture(t);
  const parent = core.task("main", "父任务", { auto: true, notify: "none" });
  let childId = "";
  core.runtime.run = async (req) => {
    req.budget!.request();
    if (req.input === "父任务") {
      const child = await req.tools.delegate.call({ task: "子审查" });
      childId = child.id;
      core.s.patch(child.id, { budget: { calls: 1 } });
      await req.tools.result_submit.call({ summary: "父任务已提前完成" });
      return "父任务已提前完成";
    }
    await req.tools.progress_report.call({
      progress: "已读完核心文件",
      next: "补充测试结论",
    });
    if (req.input === "子审查") req.budget!.request();
    return "子审查完成";
  };
  await idle(core);

  assert.equal(core.s.need(parent.id).status, "completed");
  assert.equal(core.s.need(childId).status, "budget_exhausted");
  await core.poll();
  const pausedReports = core.s.queue().filter((m) => m.meta.taskReport);
  assert.equal(pausedReports.length, 1);
  assert.equal(pausedReports[0].meta.taskReport[0].id, childId);
  assert.equal(pausedReports[0].meta.taskReport[0].status, "budget_exhausted");
  assert.ok(core.s.all("inbox").some((item) => item.task === childId));

  core.controlTask(childId, "continue", { note: "给出结论" });
  await idle(core);
  assert.equal(core.s.need(childId).status, "completed");
  await core.poll();
  const allReports = core.s.queue().filter((m) => m.meta.taskReport);
  assert.ok(
    allReports.some((m) =>
      m.meta.taskReport.some(
        (r: { id: string; status: string }) =>
          r.id === childId && r.status === "completed",
      ),
    ),
  );
});
