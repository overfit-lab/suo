import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { action } from "../packages/core/commands.ts";
import { Budget } from "../packages/autonomy/budget.ts";
import { verdictFor } from "../packages/policy/engine.ts";
import { matchesLocalAllowlist, webFetch } from "../packages/shared/net.ts";
import { RunScope } from "../packages/tasks/scope.ts";
import { uid } from "../packages/storage/index.ts";
import { fixture, idle } from "./fixture.ts";

test("RunScope aborts first, disposes in LIFO order, and isolates disposer errors", () => {
  const scope = new RunScope();
  const order: string[] = [];
  scope.signal.addEventListener("abort", () => order.push("abort"), {
    once: true,
  });
  scope.onDispose(() => order.push("first"));
  const unreg = scope.onDispose(() => order.push("removed"));
  scope.onDispose(() => {
    order.push("throws");
    throw new Error("boom");
  });
  scope.onDispose(() => order.push("last"));
  unreg();

  const origError = console.error;
  console.error = () => {};
  try {
    scope.dispose();
    scope.dispose();
  } finally {
    console.error = origError;
  }

  assert.equal(scope.signal.aborted, true);
  assert.equal(scope.isDisposed, true);
  assert.deepEqual(order, ["abort", "last", "throws", "first"]);

  let lateRan = false;
  scope.onDispose(() => {
    lateRan = true;
  });
  assert.equal(lateRan, true);
});

test("async isolated task creation and async memory refresh work cleanly", async (t) => {
  const { core, home } = fixture(t);
  const task = await core.tasks.create(
    "main",
    {
      title: "异步隔离任务",
      goal: "检查隔离目录",
      workspaceMode: "isolated",
      capability: { workspace: "write" },
      auto: false,
    },
    { authority: "owner" },
  );
  assert.equal(task.workspaceMode, "isolated");
  const ws = core.workspaces.require(String(task.workspaceId));
  assert.equal(ws.isolated, true);
  assert.equal(existsSync(ws.root), true);
  assert.notEqual(ws.root, join(home, "workspace"));

  core.workspaces.release(ws.id);
  await core.workspaces.drainCleanups();
  assert.equal(existsSync(ws.root), false);

  const mem = core.memory.add("main", {
    title: "异步刷新测试",
    key: "async-refresh",
    content: "初始记忆内容",
  });
  const entry = core.memory.files.entries.get(mem.id)!;
  const filePath = join(core.memory.files.dir, entry.file);
  writeFileSync(
    filePath,
    readFileSync(filePath, "utf8").replace("初始记忆内容", "验证异步记忆索引更新"),
  );
  await core.memory.files.refreshAsync();
  const hits = core.memory.recall("main", { query: "异步记忆索引" });
  assert.ok(hits.items.some((hit) => hit.id === mem.id));
});

test("subagents share TaskSlots concurrency limit with top-level directory tasks", async (t) => {
  const { core } = fixture(t);
  await action(core, "main", "config", { values: { projectWorkers: "1" } });

  let activeSubagents = 0;
  let maxConcurrent = 0;
  core.runtime.run = async (req) => {
    if (req.input === "总控") {
      const a = await req.tools.delegate.call({
        task: "子任务A",
        workspace: "shared",
      });
      const b = await req.tools.delegate.call({
        task: "子任务B",
        workspace: "shared",
      });
      const reports = await req.tools.wait_agents.call({ ids: [a.id, b.id] });
      return [reports[a.id].result, reports[b.id].result].sort().join("+");
    }
    activeSubagents++;
    maxConcurrent = Math.max(maxConcurrent, activeSubagents);
    await new Promise((resolve) => setTimeout(resolve, 40));
    activeSubagents--;
    return req.input;
  };

  const parent = core.task("main", "总控", {
    auto: true,
    access: { workspace: "read" },
  });
  await idle(core);
  assert.equal(maxConcurrent, 1);
  assert.equal(core.s.need(parent.id).status, "completed");
  assert.equal(core.s.need(parent.id).result, "子任务A+子任务B");
});

test("parent wall-clock budget pauses while waiting on subagents", async (t) => {
  const { core } = fixture(t);
  core.runtime.run = async (req) => {
    if (req.input === "限时父任务") {
      const child = await req.tools.delegate.call({
        task: "耗时子任务",
        workspace: "shared",
      });
      // Give the child a generous independent deadline so only the parent timer is tested.
      core.s.patch(child.id, { budget: { seconds: 5 }, deadline: null });
      const reports = await req.tools.wait_agents.call({ ids: child.id });
      return reports[child.id].result;
    }
    await new Promise((resolve) => setTimeout(resolve, 260));
    return "子任务已完成";
  };

  const parent = core.task("main", "限时父任务", {
    auto: true,
    budget: { seconds: 0.2 },
  });
  await idle(core);
  assert.equal(
    core.s.need(parent.id).status,
    "completed",
    core.s.need(parent.id).error,
  );
  assert.equal(core.s.need(parent.id).result, "子任务已完成");
});

test("usage, tree traces and feedSeen persist in dedicated SQLite tables", (t) => {
  const { core } = fixture(t);
  const runId = uid("run");
  const budget = new Budget(core.s, runId, "main", "interactive");
  budget.request();
  budget.record({
    input: 100,
    output: 50,
    cacheRead: 10,
    cacheWrite: 5,
    cost: { total: 0.002 },
  });
  budget.recordContext(155, 8192);

  const usage = core.s.usage.get(runId);
  assert.equal(usage?.requests, 1);
  assert.equal(usage?.contextTokens, 155);
  assert.equal(core.s.all("usage").length, 0);

  core.s.traces.save({
    conversationId: "main",
    phase: "event",
    treeRevision: 1,
    trace: [{ path: "root", status: "success" }],
    versions: {},
  });
  assert.equal(core.s.traces.latest()?.treeRevision, 1);
  assert.equal(core.s.all("treeTrace").length, 0);

  core.s.feedSeen.save("feed_1", ["a", "b"], 1000);
  assert.deepEqual(core.s.feedSeen.get("feed_1"), ["a", "b"]);
  assert.equal(core.s.all("feedSeen").length, 0);

  for (const kind of ["usage", "treeTrace", "feedSeen"]) {
    assert.throws(() => core.s.put(kind, {}));
  }
});

test("Full Access allows login policy and web.localAllowlist governs local fetches", async (t) => {
  assert.equal(verdictFor("full", "login"), "allow");
  assert.equal(verdictFor("auto", "login"), "deny");
  assert.equal(verdictFor("ask", "login"), "deny");
  assert.equal(verdictFor("plan", "login"), "deny");

  assert.equal(
    matchesLocalAllowlist(new URL("http://localhost:3000/api"), "localhost"),
    true,
  );
  assert.equal(
    matchesLocalAllowlist(
      new URL("http://127.0.0.1:4100/health"),
      "127.0.0.1:4100",
    ),
    true,
  );
  assert.equal(
    matchesLocalAllowlist(
      new URL("http://127.0.0.1:4101/health"),
      "127.0.0.1:4100",
    ),
    false,
  );
  assert.equal(
    matchesLocalAllowlist(new URL("http://nas.local/rss"), "*.local"),
    true,
  );

  const server = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
    res.end("local allowlist ok");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const url = `http://127.0.0.1:${address.port}/`;

  await assert.rejects(
    webFetch(url, 0, t.signal),
    /Local, private and reserved/,
  );
  const fetched = await webFetch(url, 0, t.signal, {
    localAllowlist: `127.0.0.1:${address.port}`,
  });
  assert.match(fetched.text, /local allowlist ok/);
});
