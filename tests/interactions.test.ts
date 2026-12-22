import { test } from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./fixture.ts";
import { action } from "../packages/core/commands.ts";
import { inboxPage } from "../packages/core/inbox.ts";
import { activityFor } from "../packages/core/activity.ts";
import { registry } from "../packages/tools/index.ts";
import { anchorAt, treeLayout, zoomAt } from "../apps/web/src/treeLayout.ts";
import { at, moveNode, prune, setNode } from "../apps/web/src/treeEdits.ts";
import { summarizeTree } from "../apps/web/src/treeActivity.ts";
import {
  describeSkillBinding,
  formatSkillSummary,
} from "../apps/web/src/treeSkillBinding.ts";
import { buildUrl, parseLocation } from "../apps/web/src/routes.ts";
import { resolveTheme } from "../apps/web/src/theme.ts";
import {
  compactChat,
  contextUsage,
  inferContextWindow,
} from "../packages/context/usage.ts";
import {
  resolveChatModel,
  resolveTaskModel,
} from "../packages/context/modelSettings.ts";

test("tree and branch totals aggregate action calls separately from condition checks", () => {
  const label = { title: "节点", detail: "" };
  const stats = { uses: 4, done: 3, failed: 1, last: 1 };
  const branch = {
    ...label,
    id: "sequence",
    type: "sequence",
    children: [
      { ...label, id: "gate", type: "condition", stats },
      { ...label, id: "notice", type: "remind", stats },
    ],
  };
  const root = {
    ...label,
    id: "root",
    type: "root",
    children: [branch, { ...label, id: "assistant", type: "agent", stats }],
  };
  assert.deepEqual(summarizeTree(root), { total: 5, uses: 8 });
  assert.deepEqual(summarizeTree(branch), { total: 3, uses: 4 });
});

test("sorting notices by arrival keeps pagination stable when they are read and archived", async (ctx) => {
  const { core, restart } = fixture(ctx);
  const approve = core.approval("main", "mcp", "等待批准", { name: "fixture" });
  for (let i = 0; i < 305; i++) core.s.inbox("main", `消息 ${i}`, "内容");
  const page = inboxPage(core.s, "active");
  assert.equal(page.rows.length, 40);
  const notice = page.rows[12];
  const args = { id: notice.id, expectedRevision: notice.revision };
  await action(core, "main", "inbox.read", args);
  await assert.rejects(action(core, "main", "inbox.archive", args), /已更新/);
  assert.deepEqual(core.snapshot().inbox, { total: 305, unread: 304 });
  assert.equal((await action(core, "main", "inbox.archiveRead", {})).count, 1);
  assert.deepEqual(core.snapshot().inbox, { total: 304, unread: 304 });
  const all = page.rows.slice();
  let next = page.next;
  while (next) {
    const more = inboxPage(core.s, "active", next);
    all.push(...more.rows);
    next = more.next;
  }
  assert.equal(new Set(all.map((r) => r.id)).size, 305);
  const nextCore = await restart();
  const archived = inboxPage(nextCore.s, "archive").rows;
  assert.deepEqual(
    archived.map((r) => r.id),
    [notice.id],
  );
  await action(nextCore, "main", "inbox.restore", {
    id: notice.id,
    expectedRevision: archived[0].revision,
  });
  await action(nextCore, "main", "inbox.readAll", {});
  assert.deepEqual(nextCore.snapshot().inbox, { total: 305, unread: 0 });
  assert.equal(inboxPage(nextCore.s, "unread").rows.length, 0);
  assert.throws(() => inboxPage(nextCore.s, "archived"), /收件箱分类/);
  for (let i = 0; i < 42; i++) {
    const row = nextCore.s.inbox("main", `归档 ${i}`, "内容");
    await action(nextCore, "main", "inbox.archive", {
      id: row.id,
      expectedRevision: row.revision,
    });
  }
  const firstArchived = inboxPage(nextCore.s, "archive");
  assert.equal(firstArchived.rows.length, 40);
  assert.ok(firstArchived.next);
  const moreArchived = inboxPage(nextCore.s, "archive", firstArchived.next);
  assert.equal(moreArchived.rows.length, 2);
  assert.equal(moreArchived.next, null);
  assert.equal(nextCore.s.need(approve.id).status, "pending");
});

test("skill binding groups by skillId, resolves legacy row ids, and summarizes active status without versions", () => {
  const mk = (id: string, version: number, enabled: boolean, title = "同步天气") => ({
    id, kind: "skill", chat: "main", skillId: "pkg_demo", title,
    version, enabled, status: "effective", kindName: "program", created: 0, updated: 0, revision: 1,
  });
  const [v1, v2] = [mk("skill_v1", 1, false, "旧标题"), mk("skill_v2", 2, true, "同步天气")];
  const upgraded = describeSkillBinding({ skillId: "pkg_demo" }, [v1, v2]);
  assert.equal(upgraded.value, "pkg_demo");
  assert.equal(upgraded.unavailable, false);
  assert.deepEqual(upgraded.selectable.map((s) => s.skillId), ["pkg_demo"]);
  assert.equal(upgraded.selectable[0].title, "同步天气");
  assert.equal(formatSkillSummary({ skillId: "pkg_demo" }, [v1, v2]), "同步天气");
  const legacy = describeSkillBinding({ skillId: v1.id, version: 1 }, [v1, v2]);
  assert.equal(legacy.value, "pkg_demo");
  assert.equal(legacy.unavailable, false);
  const disabled = describeSkillBinding({ skillId: "pkg_demo" }, [v1]);
  assert.equal(disabled.unavailable, true);
  assert.equal(formatSkillSummary({ skillId: "pkg_demo" }, [v1]), "旧标题（未启用）");
  const deleted = describeSkillBinding({ skillId: "pkg_gone" }, [v2]);
  assert.equal(deleted.unavailable, true);
  assert.equal(deleted.bound, undefined);
  assert.equal(formatSkillSummary({ skillId: "pkg_gone" }, [v2]), "技能已移除");
});

test("chat progress follows the message page and omits search terms, results and unrelated turns", async (ctx) => {
  const { core } = fixture(ctx);
  const chat = "main";
  const run = core.s.put("run", { chat, status: "running" });
  const tools = registry(core, chat, run.id, new AbortController().signal);
  core.s.add(chat, "user", "隐私测试词 654321 响应正文", {}, "web");
  await tools.history_search.call({ query: "隐私测试词" });
  const live = activityFor(core.s, chat, [], run.id).get(run.id)!;
  assert.equal(live.steps[0].receipt?.count, 1);
  assert.doesNotMatch(JSON.stringify(live), /隐私测试词|响应正文/);
  const msg = core.s.add(chat, "assistant", "已经找到", { runId: run.id });
  core.s.patch(run.id, { status: "completed" });
  for (let i = 0; i < 130; i++)
    core.s.put("operation", { chat, runId: "another", title: "irrelevant" });
  assert.deepEqual(
    activityFor(core.s, chat, [msg]).get(run.id)?.steps,
    live.steps,
  );
  assert.equal(activityFor(core.s, "another", [msg]).size, 0);
  assert.equal(
    activityFor(core.s, chat, [
      { ...msg, meta: { ...msg.meta, suppressed: true } },
    ]).size,
    0,
  );
});

test("tree layout preserves sibling order, separates labels and zoom keeps its anchor", () => {
  const root = {
    id: "root",
    title: "梭",
    children: [2, 5, 3, 8, 1].map((count, i) => ({
      id: `b${i}`,
      title: "这是一个很长的分支名称",
      children: Array.from({ length: count }, (_, n) => ({
        id: `n${i}-${n}`,
        title: "提醒携带文件和身份证",
      })),
    })),
  };
  for (const direction of ["down", "right", "up"] as const) {
    const { nodes } = treeLayout(root, direction);
    assert.equal(nodes.size, 25);
    if (direction === "right") {
      assert.ok(nodes.get("root")!.x < nodes.get("b0")!.x);
      assert.ok(nodes.get("b0")!.y < nodes.get("b1")!.y);
    } else {
      assert.equal(
        nodes.get("root")!.y < nodes.get("b0")!.y,
        direction === "down",
      );
      assert.ok(nodes.get("b0")!.x < nodes.get("b1")!.x);
    }
    for (const p of nodes.values())
      for (const q of nodes.values())
        if (p.id !== q.id)
          assert.ok(
            Math.abs(p.x - q.x) > (p.width + q.width) / 2 ||
              Math.abs(p.y - q.y) > (p.height + q.height) / 2,
          );
  }
  assert.deepEqual(zoomAt({ x: 1, y: 0, scale: 1 }, 2, { x: 10, y: 4 }), {
    x: -8,
    y: -4,
    scale: 2,
  });
  assert.deepEqual(
    anchorAt({ x: 1, y: 0, scale: 2 }, { x: 4, y: -1 }, { x: 1, y: 5 }),
    { x: 7, y: -12, scale: 2 },
  );
});

test("editing, moving and pruning preserve independent branches and the original draft", () => {
  const reminder = { type: "remind", template: "发票" };
  const group = { type: "parallel", children: [{ type: "nothing" }] };
  const root = { type: "sequence", children: [reminder, group] };
  const moved = moveNode(root, [0], [1], "inside")!;
  assert.deepEqual(moved.path, [0, 1]);
  assert.deepEqual(at(moved.root, moved.path), reminder);
  assert.equal(moveNode(moved.root, [0], [0, 1], "after"), undefined);
  assert.equal(moveNode(root, [1, 0], [0], "before"), undefined);
  const reversed = moveNode(root, [1], [0], "before")!;
  assert.deepEqual(reversed.root.children, [group, reminder]);
  const updated = setNode(root, [1, 0], reminder);
  assert.deepEqual(prune(updated, [1, 0]), {
    root: { type: "sequence", children: [reminder] },
    parent: [],
  });
  assert.equal(prune(group, [0]), null);
  assert.equal(at(root, [1, 0]).type, "nothing");
});

test("pathname router parses and builds clean chat and page URLs", () => {
  assert.equal(buildUrl({ chatId: "main" }), "/");
  assert.equal(buildUrl({ chatId: "chat_1" }), "/chats/chat_1");
  assert.equal(
    buildUrl({ chatId: "chat_1", message: "m1" }),
    "/chats/chat_1?message=m1",
  );
  assert.equal(buildUrl({ view: "tree" }), "/tree");
  assert.equal(buildUrl({ view: "settings" }), "/settings");
  assert.equal(
    buildUrl({ view: "settings", section: "projects", item: "add" }),
    "/settings/projects?item=add",
  );
  assert.equal(
    buildUrl({ view: "settings", section: "models", provider: "openai" }),
    "/settings/models/openai",
  );
  assert.equal(
    buildUrl({ view: "tasks", filter: "done" }),
    "/tasks?filter=done",
  );

  assert.deepEqual(parseLocation("/", ""), {
    chatId: "main",
    view: "",
    section: "general",
    provider: "",
    item: null,
    filter: "active",
    message: "",
  });
  assert.deepEqual(parseLocation("/chats/c1", "?message=m2"), {
    chatId: "c1",
    view: "",
    section: "general",
    provider: "",
    item: null,
    filter: "active",
    message: "m2",
  });
  assert.deepEqual(parseLocation("/settings/models/openai", ""), {
    chatId: null,
    view: "settings",
    section: "models",
    provider: "openai",
    item: null,
    filter: "active",
    message: "",
  });
  assert.deepEqual(parseLocation("/tree", "?item=n1&filter=custom"), {
    chatId: null,
    view: "tree",
    section: "general",
    provider: "",
    item: "n1",
    filter: "custom",
    message: "",
  });
});

test("theme resolver derives active theme directly from preference and system setting", () => {
  assert.equal(resolveTheme("dark", false), "dark");
  assert.equal(resolveTheme("light", true), "light");
  assert.equal(resolveTheme("system", true), "dark");
  assert.equal(resolveTheme("system", false), "light");
  assert.equal(resolveTheme(undefined, true), "dark");
});

test("context usage reports real windows, ACP updates and compaction resets", async (t) => {
  const { core } = fixture(t);
  assert.equal(inferContextWindow("claude-opus-4-6[1m]"), 1_000_000);
  assert.equal(inferContextWindow("model[256k]"), 256_000);
  assert.equal(inferContextWindow("claude-sonnet"), null);

  const empty = contextUsage(core.s, "main", { window: 200_000 });
  assert.equal(empty.used, 0);
  assert.equal(empty.window, 200_000);
  assert.equal(empty.remaining, 200_000);
  assert.equal(empty.canCompact, false);

  const externalUnknown = contextUsage(core.s, "main", {
    external: true,
    model: "claude-sonnet",
  });
  assert.equal(externalUnknown.used, null);
  assert.equal(externalUnknown.window, null);
  assert.equal(externalUnknown.source, "unknown");

  const externalInferred = contextUsage(core.s, "main", {
    external: true,
    model: "claude-opus-4-6[1m]",
  });
  assert.equal(externalInferred.window, 1_000_000);
  assert.equal(externalInferred.used, null);

  core.s.add("main", "user", "a".repeat(1200), {}, "web", "done");
  core.s.add("main", "assistant", "b".repeat(1200), {}, "pi", "done");

  const before = contextUsage(core.s, "main", { window: 4000 });
  assert.ok(before.used !== null && before.used > 600);
  assert.equal(before.remaining, 4000 - before.used!);
  assert.equal(before.messages, 2);
  assert.equal(before.canCompact, true);

  core.s.patch("main", {
    contextUsage: { used: 48_000, window: 200_000, lastSeq: 2 },
  });
  const acpReported = contextUsage(core.s, "main", { external: true });
  assert.equal(acpReported.used, 48_000);
  assert.equal(acpReported.window, 200_000);
  assert.equal(acpReported.remaining, 152_000);
  assert.equal(acpReported.source, "reported");

  const compacted = compactChat(core.s, "main");
  assert.equal(compacted.count, 2);

  const after = contextUsage(core.s, "main", { window: 4000 });
  assert.equal(after.messages, 0);
  assert.equal(after.compacted, 2);
  assert.equal(after.canCompact, false);
  assert.ok(after.used !== null && after.used < before.used!);

  const saved = core.runtime.save({
    key: "test-key",
    definition: {
      name: "自定义服务",
      api: "openai-completions",
      baseUrl: "https://example.invalid/v1",
      models: ["my-model"],
      reasoning: false,
      contextWindow: 256_000,
    },
  });
  assert.equal(core.runtime.window(`pi/${saved.id}/my-model`), 256_000);

  const fallback = core.runtime.save({
    key: "test-key-2",
    definition: {
      name: "默认窗口服务",
      api: "openai-completions",
      baseUrl: "https://example.invalid/v1",
      models: ["default-model"],
      reasoning: false,
    },
  });
  assert.equal(core.runtime.window(`pi/${fallback.id}/default-model`), 128_000);
});

test("canonical model and effort resolver handles global defaults, chat overrides, workers and tree overrides", async (t) => {
  const { core } = fixture(t);
  const prefs = { "agent.default": "pi/openai/gpt-5", "agent.effort": "high" };

  // Default chat inherits global backend and effort
  assert.deepEqual(resolveChatModel(prefs, { backend: undefined, model: null, effort: null }), {
    backend: "pi/openai/gpt-5",
    model: null,
    effort: "high",
  });

  // Chat switched to a different model does not inherit old default effort
  assert.deepEqual(
    resolveChatModel(prefs, { backend: "pi/openai/gpt-4.1", model: null, effort: null }),
    { backend: "pi/openai/gpt-4.1", model: null, effort: null },
  );

  // Explicit chat effort wins even on a different model
  assert.deepEqual(
    resolveChatModel(prefs, { backend: "pi/openai/gpt-4.1", model: null, effort: "low" }),
    { backend: "pi/openai/gpt-4.1", model: null, effort: "low" },
  );

  // Behavior-tree agent override to a different backend clears incompatible model & effort
  assert.deepEqual(
    resolveChatModel(
      prefs,
      { backend: "claude", model: "pro", effort: "high" },
      "codex",
    ),
    { backend: "codex", model: null, effort: null },
  );

  // Worker inherits parent chat's effective backend, model and effort
  assert.deepEqual(
    resolveTaskModel(
      prefs,
      { backend: "claude", model: "pro", effort: "high" },
      {},
    ),
    { backend: "claude", model: "pro", effort: "high" },
  );

  // Worker switching model drops inherited effort unless explicitly given
  assert.deepEqual(
    resolveTaskModel(
      prefs,
      { backend: "claude", model: "pro", effort: "high" },
      { model: "light" },
    ),
    { backend: "claude", model: "light", effort: null },
  );

  // New chat without explicit backend stays unpinned and follows global default
  core.s.patch("preferences", {
    values: { ...core.s.prefs(), "agent.default": "pi/openai/gpt-5", "agent.effort": "medium" },
  });
  const fresh = core.chats.new({ title: "默认新聊天" });
  assert.equal(fresh.backend, undefined);
  assert.deepEqual(resolveChatModel(core.s.prefs(), fresh), {
    backend: "pi/openai/gpt-5",
    model: null,
    effort: "medium",
  });

  // Global worker default separates fast foreground chat from strong background tasks
  const splitPrefs = {
    "agent.default": "pi/openai/gpt-4.1-mini",
    "agent.effort": "low",
    "agent.worker": "pi/openai/gpt-5",
    "agent.workerEffort": "high",
  };
  assert.deepEqual(
    resolveChatModel(splitPrefs, { backend: undefined, model: null, effort: null }),
    { backend: "pi/openai/gpt-4.1-mini", model: null, effort: "low" },
  );
  assert.deepEqual(
    resolveTaskModel(splitPrefs, { backend: undefined, model: null, effort: null }, {}),
    { backend: "pi/openai/gpt-5", model: null, effort: "high" },
  );

  // Global ACP worker model + effort separates fast foreground chat from strong ACP tasks
  const acpSplitPrefs = {
    "agent.default": "pi/openai/gpt-4.1-mini",
    "agent.effort": "low",
    "agent.worker": "codex",
    "agent.workerModel": "gpt-5-codex",
    "agent.workerEffort": "high",
  };
  assert.deepEqual(
    resolveTaskModel(acpSplitPrefs, { backend: undefined, model: null, effort: null }, {}),
    { backend: "codex", model: "gpt-5-codex", effort: "high" },
  );

  // Global ACP default assistant + model + effort cascades to chats and drops effort on model switch
  const acpDefaultPrefs = {
    "agent.default": "codex",
    "agent.model": "gpt-5-codex",
    "agent.effort": "high",
  };
  assert.deepEqual(
    resolveChatModel(acpDefaultPrefs, { backend: undefined, model: null, effort: null }),
    { backend: "codex", model: "gpt-5-codex", effort: "high" },
  );
  assert.deepEqual(
    resolveChatModel(acpDefaultPrefs, { backend: undefined, model: "o4-mini", effort: null }),
    { backend: "codex", model: "o4-mini", effort: null },
  );

  // Switching model/effort on a delegated task chat syncs to its linked task
  const task = core.s.put("task", {
    chat: "main",
    title: "重构模块",
    backend: "pi/openai/gpt-4.1-mini",
    status: "waiting_input",
    goal: "重构模块",
  });
  const taskChat = core.chats.new({ title: "重构模块", backend: "pi/openai/gpt-4.1-mini" });
  core.s.patch(taskChat.id, { delegatedTask: task.id });
  core.chats.change(taskChat.id, {
    backend: "pi/openai/gpt-5",
    effort: "high",
  });
  const updatedTask = core.s.need(task.id, "task");
  assert.equal(updatedTask.backend, "pi/openai/gpt-5");
  assert.equal(updatedTask.effort, "high");
});
