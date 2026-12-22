import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { fixture, idle } from "./fixture.ts";
import { action } from "../packages/core/commands.ts";
import { registry } from "../packages/tools/index.ts";
import { uid } from "../packages/storage/index.ts";
import { backend, reply, type Payload } from "./chatStream.ts";
import type { Suo } from "../packages/core/index.ts";

function tools(core: Suo, t: TestContext, chat = "main") {
  return registry(core, chat, uid(), t.signal);
}

test(
  "Pi resumes a review in the same workspace with tool results after exhausting calls and restarting",
  { timeout: 15000 },
  async (t) => {
    const { core, restart } = fixture(t);
    core.runtime.setKey("opencode-go", "fixture");
    core.s.patch("main", { backend });
    const requests: Payload[] = [];
    const original = globalThis.fetch;
    t.after(() => {
      globalThis.fetch = original;
    });
    globalThis.fetch = async (url, init) => {
      const request = (await new Request(url, init).json()) as Payload;
      requests.push(request);
      return requests.length === 1
        ? reply([
            {
              name: "artifact_create",
              args: { title: "线索.txt", content: "实际证据" },
            },
          ])
        : reply([{ name: "result_submit", args: { summary: "已核对证据" } }]);
    };
    const first = tools(core, t);
    const child = await first.review.call({
      code: "function add(a,b) {return a-b}",
      purpose: "加法",
    });
    core.s.patch(child.id, { budget: { calls: 1, seconds: 60 } });
    const result = (await first.wait_agents.call({ ids: child.id }))[child.id];
    assert.equal(result.status, "budget_exhausted", JSON.stringify(result));
    assert.equal(result.model_calls, 1);
    assert.equal(result.files.length, 1);
    const task = core.s.need(child.id);
    const next = await restart();
    await action(next, "main", "config", { values: { tellBudget: "always" } });
    const after = tools(next, t);
    await after.send_agent.call({ agent: child.id, text: "继续核对" });
    const final = (await after.wait_agents.call({}))[child.id];
    assert.equal(final.status, "completed", JSON.stringify(final));
    assert.equal(final.result, "已核对证据");
    assert.equal(final.model_calls, 2);
    assert.deepEqual(final.files, result.files);
    const resumed = next.s.need(child.id);
    assert.ok(resumed.deadline > task.deadline);
    assert.equal(resumed.targetChat, task.targetChat);
    assert.equal(resumed.copy.directory, task.copy.directory);
    const closed = await after.cancel_agent.call({ agent: child.id });
    assert.equal(closed.closed, true);
    assert.equal(closed.result, final.result);
    await assert.rejects(
      after.send_agent.call({ agent: child.id, text: "继续" }),
    );
    assert.equal(requests.length, 2);
    assert.doesNotMatch(
      JSON.stringify(requests[0].messages),
      /Model calls left/,
    );
    assert.match(JSON.stringify(requests[1].messages), /Model calls left: 1/);
    assert.ok(
      requests[1].messages.some(
        (m) => m.role === "tool" && m.content.includes(result.files[0]),
      ),
      JSON.stringify(requests[1].messages).slice(-2000),
    );
    assert.match(JSON.stringify(requests[1].messages), /继续核对/);
    assert.deepEqual(
      next.s
        .all("attempt")
        .map((a) => a.status)
        .sort(),
      ["budget_exhausted", "completed"],
    );
  },
);

test(
  "two waiting parents release background slots and collect only their own children",
  { timeout: 6000 },
  async (t) => {
    const { core } = fixture(t);
    await action(core, "main", "config", { values: { projectWorkers: "2" } });
    const parents = ["甲", "乙"].map((title) =>
      core.task("main", title, { auto: true, access: { workspace: "read" } }),
    );
    core.runtime.run = async (req) => {
      req.budget!.request();
      if (req.input.length > 1) return req.input;
      const child = await req.tools.delegate.call({
        task: req.input + "的检查",
        workspace: "share",
      });
      const states = await req.tools.wait_agents.call({});
      await req.tools.result_submit.call({ summary: states[child.id].result });
      return "汇总";
    };
    await idle(core);
    for (const parent of parents) {
      const row = core.s.need(parent.id);
      assert.equal(row.result, parent.title + "的检查", row.error);
      assert.equal(row.spent.calls, 2);
    }
  },
);

test(
  "a parent returning early gets the failed and exhausted reports and can continue just one child",
  { timeout: 8000 },
  async (t) => {
    const { core } = fixture(t);
    const parent = core.task("main", "全面审查", { auto: true });
    let id: string = "";
    const inputs: string[] = [];
    core.runtime.run = async (req) => {
      req.budget!.request();
      if (req.input === "审查 A") {
        await req.tools.progress_report.call({
          progress: "找到了调用点",
          next: "核对参数",
        });
        req.budget!.request();
        return "unreachable";
      }
      if (req.input === "审查 B") throw new Error("读取失败");
      if (req.input === "核对参数") {
        assert.equal(req.context.checkpoint?.completed, "找到了调用点");
        return "核对完成";
      }
      inputs.push(req.input);
      if (req.input === "全面审查") {
        id = (await req.tools.delegate.call({ task: "审查 A" })).id;
        core.s.patch(id, { budget: { calls: 1 } });
        await req.tools.delegate.call({ task: "审查 B" });
        return "等子任务的结果";
      }
      await req.tools.send_agent.call({ agent: id, text: "核对参数" });
      const report = (await req.tools.wait_agents.call({ ids: [id] }))[id];
      await req.tools.result_submit.call({ summary: report.result });
      return "完成";
    };
    await idle(core);
    const row = core.s.need(parent.id);
    assert.equal(row.status, "completed", row.error);
    assert.equal(row.result, "核对完成");
    assert.equal(inputs.length, 2);
    assert.match(inputs[1], /budget_exhausted/);
    assert.match(inputs[1], /读取失败/);
    assert.equal(row.spent.calls, 5);
    await core.poll();
    assert.equal(core.s.all("inbox").length, 1);
  },
);

test("children respect cumulative cost and ancestor calls across turns", async (t) => {
  const { core } = fixture(t);
  const caller = tools(core, t);
  const task = await caller.delegate.call({
    task: "预算检查",
  });
  core.s.patch(task.id, { budget: { calls: 1, cost: 1 } });
  core.runtime.run = async (req) => {
    req.budget!.request();
    req.budget!.record({
      input: 1,
      output: 2,
      cacheRead: 0,
      cacheWrite: 0,
      cost: { total: 1 },
    });
    req.budget!.request();
    return "unreachable";
  };
  const reports = await caller.wait_agents.call({ ids: task.id });
  assert.equal(reports[task.id].status, "cost_exhausted");
  await assert.rejects(
    caller.send_agent.call({ agent: task.id, text: "继续" }),
  );
  const other = tools(core, t, core.chats.new({}).id);
  await assert.rejects(other.wait_agents.call({ ids: task.id }), /this assistant/);
  const parent = core.task("main", "父任务", {
    auto: true,
    budget: { calls: 2 },
  });
  core.runtime.run = async (req) => {
    req.budget!.request();
    if (req.input === "子任务") {
      req.budget!.request();
      return "unreachable";
    }
    const child = await req.tools.delegate.call({ task: "子任务" });
    const first = await req.tools.wait_agents.call({ ids: child.id });
    assert.equal(first[child.id].status, "budget_exhausted");
    await assert.rejects(
      req.tools.send_agent.call({ agent: child.id, text: "继续" }),
      { status: "budget_exhausted" },
    );
    await req.tools.result_submit.call({ summary: "部分结果" });
    return "已提交";
  };
  await idle(core);
  assert.equal(core.s.need(parent.id).result, "部分结果");
  assert.equal(core.s.need(parent.id).spent.calls, 2);
});

test(
  "seven exhausted reviews wake the parent once, and one continuation completes the review",
  { timeout: 12000 },
  async (t) => {
    const { core } = fixture(t);
    const parent = core.task("main", "review all", { auto: true });
    const calls: string[] = [];
    core.runtime.run = async (req) => {
      req.budget!.request();
      if (req.input === "review all") {
        const ids = [];
        for (let n = 0; n < 7; n++) {
          const child = await req.tools.delegate.call({
            task: `read ${n}`,
          });
          core.s.patch(child.id, {
            budget: { calls: n < 5 ? 32 : 28, seconds: 1500 },
          });
          ids.push(child.id);
        }
        const result = await req.tools.wait_agents.call({ ids });
        assert.equal(Object.keys(result).length, 7);
        for (const [i, id] of ids.entries()) {
          assert.equal(result[id].status, "budget_exhausted");
          assert.equal(result[id].model_calls, i < 5 ? 32 : 28);
        }
        await req.tools.send_agent.call({
          agent: ids[0],
          text: "report findings",
        });
        const update = await req.tools.wait_agents.call({ ids: ids[0] });
        await req.tools.result_submit.call({ summary: update[ids[0]].result });
        return "complete";
      }
      calls.push(req.input);
      if (req.input.startsWith("read ")) {
        for (let i = 0; i < 32; i++) req.budget!.request();
      }
      return "findings";
    };
    await idle(core);
    const result = core.s.need(parent.id);
    assert.equal(result.result, "findings", result.error);
    assert.equal(result.spent.calls, 218);
    assert.equal(calls.length, 8);
    await core.poll();
    assert.deepEqual(
      core.s.all("inbox").map((item) => item.title),
      [parent.title],
    );
  },
);

test(
  "a live model receives one report and can follow up on an answered child",
  { timeout: 5000 },
  async (t) => {
    const { core } = fixture(t);
    const parent = core.task("main", "核对", { auto: true });
    const updates: string[] = [];
    core.runtime.run = async (req) => {
      req.budget!.request();
      if (req.input !== "核对") return `完成 ${req.input}`;
      const ready = Promise.withResolvers<void>();
      req.onSteer?.((text, take) => {
        updates.push(text);
        take();
        ready.resolve();
      });
      const child = await req.tools.delegate.call({ task: "第一次" });
      await ready.promise;
      await req.tools.send_agent.call({ agent: child.id, text: "第二次" });
      const states = await req.tools.wait_agents.call({ ids: child.id });
      return states[child.id].result;
    };
    await idle(core);
    assert.equal(updates.length, 1);
    assert.match(updates[0], /完成 第一次/);
    assert.equal(core.s.need(parent.id).result, "完成 第二次");
    assert.equal(core.s.need(parent.id).status, "completed");
  },
);

test(
  "polling, timed waits, cancellation and a wall deadline settle independently",
  { timeout: 6000 },
  async (t) => {
    const { core } = fixture(t);
    const caller = tools(core, t);
    core.runtime.run = async (req) => {
      req.budget!.request();
      if (req.input === "expire") {
        await req.tools.progress_report.call({ progress: "已核对前两项" });
        await req.tools.artifact_create.call({
          title: "已核对.txt",
          content: "前两项",
        });
      }
      await new Promise<void>((resolve) =>
        req.signal.addEventListener("abort", () => resolve(), { once: true }),
      );
      req.signal.throwIfAborted();
      return "unreachable";
    };
    const a = await caller.delegate.call({
      task: "cancel",
      workspace: "share",
    });
    const b = await caller.delegate.call({
      task: "expire",
      workspace: "share",
    });
    core.s.patch(b.id, { budget: { seconds: 0.25 } });
    await t.waitFor(() => assert.equal(core.s.need(a.id).status, "running"));
    const before = await caller.wait_agents.call({ timeout: 0 });
    assert.equal(before[a.id].status, "running");
    const after = await caller.wait_agents.call({ ids: a.id, timeout: 0.01 });
    assert.equal(after[a.id].status, "running");
    const waiting = caller.wait_agents.call({ ids: [a.id, b.id] });
    await caller.cancel_agent.call({ agent: a.id });
    const results = await waiting;
    assert.equal(results[a.id].status, "cancelled");
    assert.equal(results[b.id].status, "wall_time_exhausted");
    assert.equal(results[b.id].progress, "已核对前两项");
    assert.equal(results[b.id].files.length, 1);
    await assert.rejects(caller.send_agent.call({ agent: a.id, text: "继续" }));
    core.runtime.run = async (req) => {
      req.budget!.request();
      const file = await req.tools.artifact_get.call({
        id: results[b.id].files[0],
      });
      assert.equal(file.content, "前两项");
      return "已继续";
    };
    await caller.send_agent.call({ agent: b.id, text: "继续" });
    assert.equal(
      (await caller.wait_agents.call({ ids: b.id }))[b.id].result,
      "已继续",
    );
    await core.poll();
    await idle(core);
    assert.equal(
      core.s.all("usage").filter((row) => row.lane === "autonomous").length,
      0,
    );
  },
);

test(
  "cancelling a waiting parent stops its children and leaves a slot for the next task",
  { timeout: 6000 },
  async (t) => {
    const { core } = fixture(t);
    const parent = core.task("main", "等待", { auto: true });
    const began = Promise.withResolvers<void>();
    core.runtime.run = async (req) => {
      if (req.input === "等待") {
        await req.tools.delegate.call({ task: "执行" });
        await req.tools.wait_agents.call({});
      } else if (req.input === "执行") {
        began.resolve();
        await new Promise<void>((resolve) =>
          req.signal.addEventListener("abort", () => resolve(), { once: true }),
        );
      } else await req.tools.result_submit.call({ summary: "完成" });
      return "结束";
    };
    core.drain();
    await began.promise;
    core.controlTask(parent.id, "cancel");
    const next = core.task("main", "新任务", { auto: true });
    await idle(core);
    assert.equal(core.s.need(next.id).status, "completed");
    assert.equal(core.s.byStatus("task", "cancelled").length, 2);
  },
);

test("a parent can read and deliver its child's reported files, with unrelated files kept private", async (t) => {
  const { core } = fixture(t);
  const other = core.chats.file(
    "main",
    "other.txt",
    Buffer.from("outside"),
    true,
  );
  const parent = core.task("main", "汇总", { auto: true, budget: 5 });
  core.runtime.run = async (req) => {
    req.budget!.request();
    if (req.input !== parent.title) {
      const result = await req.tools.artifact_create.call({
        title: "审查.md",
        content: "发现一个问题",
      });
      await req.tools.result_submit.call({
        summary: "检查完成",
        files: [result.id],
      });
      return "已创建报告";
    }
    const task = await req.tools.review.call({
      code: "const total = a - b",
      purpose: "加法",
    });
    assert.equal(task.budget.calls, 4);
    const report = (await req.tools.wait_agents.call({ ids: task.id }))[
      task.id
    ];
    const file = await req.tools.artifact_get.call({ id: report.files[0] });
    await assert.rejects(req.tools.artifact_get.call({ id: other.id }));
    await assert.rejects(
      req.tools.result_submit.call({ summary: "test", files: [other.id] }),
    );
    await req.tools.result_submit.call({
      summary: file.content,
      files: report.files,
    });
    return "完成";
  };
  await idle(core);
  const result = core.s.need(parent.id);
  assert.equal(result.result, "发现一个问题", result.error);
  assert.equal(
    core.chats.readFile(result.artifacts[0], "main"),
    "发现一个问题",
  );
});

test("depth settings govern new reviews and delegations, keeping existing children reachable", async (t) => {
  const { core } = fixture(t);
  const live = tools(core, t);
  const child = await live.review.call({
    purpose: "验证汇总",
    code: "return n",
  });
  assert.equal(child.access.workspace, "read");
  assert.deepEqual(child.budget, {});
  core.runtime.run = async (req) => {
    assert.equal(req.tools.write, undefined);
    assert.equal(req.tools.delegate, undefined);
    return "通过";
  };
  await action(core, "main", "config", { values: { delegationDepth: "0" } });
  await assert.rejects(live.delegate.call({ task: "额外检查" }), /depth/i);
  const current = tools(core, t);
  assert.equal((await current.wait_agents.call({}))[child.id].result, "通过");
  assert.equal(current.review, undefined);
  for (const values of [
    { delegationDepth: "17" },
    { delegationDepth: "-1" },
    { delegationDepth: "1.5" },
    { tellBudget: "maybe" },
  ])
    await assert.rejects(action(core, "main", "config", { values }));
});
