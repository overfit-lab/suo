import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixture, input, idle } from "./fixture.ts";
import { ledger } from "../packages/memory/ledger.ts";
import { action } from "../packages/core/commands.ts";

test("memory recall follows scope, precedence, confirmation and archive visibility", async (ctx) => {
  const { core } = fixture(ctx);
  const { s, memory } = core;
  const directory = mkdtempSync(join(tmpdir(), "suo-memory-"));
  ctx.after(() => rmSync(directory, { recursive: true, force: true }));
  const project = await action(core, "main", "project.add", {
    title: "demo",
    directory,
    confirmed: true,
  });
  const base = core.conversations.new({ projectId: project.id });
  const same = core.conversations.new({ projectId: project.id });
  const other = core.conversations.new({});
  for (const scope of ["conversation", "private", "project", "scoped"]) {
    memory.add(base.id, { scope, key: "语言", content: scope });
    assert.equal(memory.get(base.id, "语言").content, scope);
  }
  assert.equal(
    memory.get(same.id, `project:${project.id}:语言`).content,
    "project",
  );
  assert.throws(() => memory.get(other.id, `project:${project.id}:语言`));
  assert.throws(() => memory.get(same.id, `conversation:${base.id}:语言`));
  const mounted = memory.get(base.id, "scoped:语言");
  assert.equal(memory.hot(base.id).memory.length, 3);
  assert.equal(memory.hot(base.id, [mounted.id, mounted.id]).memory.length, 4);
  memory.change(base.id, "archive", mounted);
  assert.equal(memory.get(base.id, "语言").content, "project");
  assert.throws(() => memory.get(base.id, mounted.id));
  assert.equal(memory.recall(base.id, { includeArchive: true }).total, 4);
  memory.change(base.id, "restore", mounted);
  assert.throws(() =>
    memory.change(base.id, "update", {
      ...mounted,
      expectedRevision: mounted.revision,
    }),
  );
  const proposal = memory.add(base.id, { content: "待确认内容" }, "agent");
  assert.equal(memory.recall(base.id, { query: "待确认" }).total, 0);
  memory.change(base.id, "confirm", proposal);
  assert.equal(memory.recall(base.id, { query: "待确认" }).total, 1);
  s.patch(other.id, { visibility: "shared" });
  assert.deepEqual(memory.recall(other.id, {}).items, []);
});

test("long term entries stay searchable when global and project context budgets fill", (ctx) => {
  const { core } = fixture(ctx);
  const { s, memory } = core;
  s.patch("main", {
    projectId: s.put("project", { title: "p", binding: "connected" }).id,
  });
  for (const scope of ["project", "private"])
    for (const key of ["a", "b", "c"])
      memory.add("main", { scope, key, content: key.repeat(1700) + " 乐谱归档" });
  const hot = memory.hot("main");
  assert.equal(hot.memory.length, 2);
  assert.equal(hot.memoryIndex?.count, 4);
  assert.equal(memory.recall("main", { query: "乐谱归档" }).total, 6);
  assert.equal(memory.recall("main", { offset: 4, limit: 1 }).items.length, 1);
  assert.throws(() => memory.add("main", { content: "字".repeat(2001) }));
});

test("actively recalled memories rise into the hot zone ahead of stale entries", (ctx) => {
  const { core } = fixture(ctx);
  const { memory } = core;
  const old = memory.add("main", {
    scope: "private",
    key: "core-pref",
    content: "核心偏好 " + "甲".repeat(1600),
  });
  memory.add("main", {
    scope: "private",
    key: "recent-1",
    content: "近期笔记一 " + "乙".repeat(1600),
  });
  memory.add("main", {
    scope: "private",
    key: "recent-2",
    content: "近期笔记二 " + "丙".repeat(1600),
  });

  const before = memory.hot("main");
  assert.ok(!before.memory.some((line) => line.includes("核心偏好")));

  const found = memory.recall("main", { query: "核心偏好" });
  assert.equal(found.total, 1);
  assert.equal(found.items[0].id, old.id);

  const after = memory.hot("main");
  assert.ok(after.memory.some((line) => line.includes("核心偏好")));
});

test("pinned memories stay in the hot zone ahead of newer entries and clear pin on archive or scoped move", async (ctx) => {
  const { core, restart } = fixture(ctx);
  const { memory } = core;
  const pinned = memory.add("main", {
    scope: "private",
    key: "always-cn",
    content: "始终使用中文回复 " + "甲".repeat(800),
  });
  memory.change("main", "pin", pinned);
  for (let i = 1; i <= 3; i++) {
    memory.add("main", {
      scope: "private",
      key: `note-${i}`,
      content: `近期记录${i} ` + "乙".repeat(1200),
    });
  }

  const next = await restart();
  const hot = next.memory.hot("main");
  assert.ok(hot.memory.some((line) => line.includes("始终使用中文回复")));
  assert.ok(hot.memory.length >= 2);

  const page = next.memory.page("main", {});
  assert.equal(page.items[0].id, pinned.id);
  assert.equal(page.items[0].pinned, true);
  assert.equal(page.items[0].tier, "pinned");

  const moved = next.memory.change("main", "move", {
    id: pinned.id,
    expectedRevision: page.items[0].revision,
    scope: "scoped",
  });
  assert.ok("pinned" in moved);
  assert.equal(moved.pinned, false);
  assert.throws(() => next.memory.change("main", "pin", moved));
});

test("markdown edits update multilingual recall and malformed entries stay isolated across restarts", async (ctx) => {
  const { core, home, restart } = fixture(ctx);
  const dir = join(home, "memory");
  const file = join(dir, "travel.md");
  const header = '---\nkey: "travel"\nscope: "private"\nupdated: 1234\n---\n';
  writeFileSync(file, header + "Kyoto 京都赏花");
  writeFileSync(join(dir, "other.md"), "incomplete");
  assert.equal(core.memory.recall("main", { query: "kyo" }).total, 1);
  assert.equal(core.memory.recall("main", { query: "赏花" }).total, 1);
  writeFileSync(file, header + "奈良公园");
  assert.equal(core.memory.recall("main", { query: "赏花" }).total, 0);
  const next = await restart();
  const row = next.memory.get("main", "travel");
  assert.equal(row.content, "奈良公园");
  assert.equal(next.snapshot().memoryErrors, 1);
  next.memory.change("main", "forget", row);
  assert.equal(next.memory.recall("main", { query: "奈良" }).total, 0);
  const cached = next.s.db
    .prepare("SELECT meta_json FROM memory_entries")
    .all();
  assert.doesNotMatch(JSON.stringify(cached), /travel/);
});

test("a context rule mounts a stable memory only when it matches and respects later changes of scope", async (ctx) => {
  const { core } = fixture(ctx);
  const { memory, tree, s } = core;
  const other = core.conversations.new({});
  const row = memory.add("main", {
    scope: "scoped",
    key: "review",
    content: "重点核对授权",
  });
  tree.save("main", "核对规范", {
    phase: "context",
    on: "message",
    root: {
      type: "sequence",
      children: [
        {
          type: "condition",
          path: "event.text",
          op: "contains",
          value: "审查",
        },
        { type: "inject", memory: ["scoped:review"] },
      ],
    },
  });
  const inspect = () => ledger(memory, "main", tree.rules());
  assert.equal(inspect().neverTriggered.length, 1);
  core.runtime.run = async (req) => req.context.memory!.join(",") || "空";
  async function request(chat: string, text: string) {
    core.conversations.send(chat, input(text));
    await idle(core);
    return s.messages(chat).at(-1)!.text;
  }
  assert.equal(await request("main", "写作"), "空");
  assert.match(await request("main", "审查"), /重点核对授权/);
  assert.deepEqual(inspect().neverTriggered, []);
  memory.change("main", "move", { id: row.id, key: "edited", scope: "scoped" });
  assert.match(await request("main", "审查"), /edited/);
  memory.change("main", "move", { id: row.id, scope: "conversation" });
  assert.equal(await request(other.id, "审查"), "空");
  memory.change("main", "archive", row);
  assert.equal(inspect().archived.length, 1);
  assert.equal(await request("main", "审查"), "空");
  memory.change("main", "forget", row);
  assert.equal(inspect().dangling.length, 1);
});

test("forgetting removes the source and answer from model context including forks", async (ctx) => {
  const { core } = fixture(ctx);
  const { memory, s, conversations: chats } = core;
  chats.send("main", input("记住 小满喜欢橙色"));
  await idle(core);
  const row = memory.owner()[0];
  memory.change("main", "confirm", row);
  const fork = chats.new({forkFrom:{conversationId:"main",throughSeq:s.need("main").lastSeq}});
  assert.match(chats.seed(fork.id)!.text,/橙色/);
  memory.change("main", "forget", row);
  assert.doesNotMatch(chats.seed(fork.id)!.text,/橙色/);
  const next = chats.send("main", input("我的偏好"));
  assert.doesNotMatch(
    JSON.stringify(chats.context(s.msg(next.messageId))),
    /橙色/,
  );
});

test("private context can use a sealed entry while shared readers see only its public outline", (ctx) => {
  const { core, home } = fixture(ctx);
  const { memory, s } = core;
  const room = core.conversations.new({});
  s.patch(room.id, { visibility: "shared" });
  writeFileSync(
    join(home, "memory", "plan.md"),
    `---
key: "plan"
scope: "private"
visibility: "private"
outline: "公开摘要"
sealed_payload: "密封内容"
---
个人计划`,
  );
  assert.match(memory.hot("main").memory[0], /密封内容/);
  assert.equal(memory.recall("main", { query: "密封内容" }).total, 1);
  assert.equal(memory.recall(room.id, { query: "密封内容" }).total, 0);
  assert.equal(memory.get(room.id, "plan").content, "公开摘要");
  assert.doesNotMatch(
    JSON.stringify([
      memory.hot(room.id),
      memory.owner(room.id),
      memory.page(room.id, {}),
    ]),
    /个人计划|密封内容/,
  );
  const cached = core.s.db
    .prepare("SELECT meta_json FROM memory_entries")
    .all();
  assert.doesNotMatch(JSON.stringify(cached), /密封内容/);
});

test("project memory lends unused context space and archived items remain discoverable by search", (ctx) => {
  const { core } = fixture(ctx);
  const { memory } = core;
  for (const key of ["a", "b", "c"])
    memory.add("main", { key, content: key.repeat(1800) + " 约定" });
  assert.equal(memory.hot("main").memory.length, 2);
  const row = memory.get("main", "c");
  memory.change("main", "archive", row);
  assert.equal(memory.recall("main", { query: "约定" }).total, 3);
  assert.equal(
    memory.recall("main", { query: "约定", includeArchive: false }).total,
    2,
  );
});

test("chat memories survive restart and deleting a chat removes only its own memories", async (ctx) => {
  const { core, restart } = fixture(ctx);
  const chat = core.conversations.new({});
  const content = "原文".repeat(1000);
  core.memory.add(chat.id, { content, scope: "conversation" });
  core.memory.add(chat.id, {
    scope: "private",
    key: "保留",
    content: "独立条目",
  });
  const again = await restart();
  const parts = again.memory.owner(chat.id).filter((r) => r.scope === "conversation");
  assert.deepEqual(
    parts.map((r) => r.content),
    [content],
  );
  again.conversations.remove(chat.id);
  assert.deepEqual(
    again.memory.owner().map((r) => r.content),
    ["独立条目"],
  );
});

test("editing a The Harness project entry preserves its filename, project and source", (ctx) => {
  const { home, core } = fixture(ctx);
  const { s, memory } = core;
  s.put("project", { title: "项目" }, "workspace");
  s.patch("main", { projectId: "workspace" });
  // Written with The Harness _entry_text and _memory_file at 363b04bc.
  const path = join(home, "memory", "中文-kyōto-3-a147f9b7.md");
  writeFileSync(
    path,
    `---
key: "中文 Kyōto 3"
scope: "project"
source: "main"
updated: 1234
provenance: "owner_verified"
recorded_at: 1230
source_message_id: "example:1"
approved_by: "owner"
approved_at: 1234
visibility: "private"
project: "workspace"
---
第一行
第二行
`,
  );
  const entry = memory.get("main", "project:workspace:中文 Kyōto 3");
  memory.change("main", "update", {
    id: entry.id,
    expectedRevision: entry.revision,
    content: entry.content + "\n第三行",
  });
  const edited = readFileSync(path, "utf8");
  assert.match(edited, /project: "workspace"/);
  assert.match(edited, /source_message_id: "example:1"/);
  assert.match(edited, /第一行\n第二行\n第三行\n$/);
});

test("memory page and recall share query ranking, filters and pinned ordering", (ctx) => {
  const { core } = fixture(ctx);
  const { memory } = core;
  for (const [key, content] of [
    ["alpha", "共同检索 甲"],
    ["beta", "共同检索 乙"],
    ["gamma", "无关条目"],
  ] as const)
    memory.add("main", { scope: "private", key, content });
  memory.change("main", "pin", memory.get("main", "beta"));
  const recalled = memory.recall("main", { query: "共同检索" });
  const page = memory.page("main", { query: "共同检索" });
  assert.deepEqual(
    page.items.map((item) => item.id),
    recalled.items.map((item) => item.id),
  );
  assert.equal(page.total, 2);
  assert.equal(page.items[0].key, "beta");
});

test("memory FTS index stays synchronized in main SQLite across edits and restarts", async (ctx) => {
  const { core, restart } = fixture(ctx);
  const { memory } = core;
  const added = memory.add("main", {
    scope: "private",
    key: "sync-test",
    content: "单一索引同步测试",
  });
  assert.equal(memory.recall("main", { query: "单一索引" }).total, 1);
  memory.change("main", "update", {
    id: added.id,
    expectedRevision: added.revision,
    content: "更新后的检索内容",
  });
  assert.equal(memory.recall("main", { query: "单一索引" }).total, 0);
  assert.equal(memory.recall("main", { query: "检索内容" }).total, 1);
  const next = await restart();
  assert.equal(next.memory.recall("main", { query: "检索内容" }).total, 1);
});

test("memory_propose proposes a revision for an existing confirmed key and applies it on confirmation", (ctx) => {
  const { core } = fixture(ctx);
  const { memory } = core;
  const original = memory.add("main", {
    scope: "private",
    key: "gpu_servers_conventions",
    content: "GPU 服务器默认使用 cuda:0",
  });
  assert.equal(original.status, "confirmed");
  assert.equal(original.revision, 1);

  // Direct owner add with conflicting content still rejects with 409.
  assert.throws(() =>
    memory.add("main", {
      scope: "private",
      key: "gpu_servers_conventions",
      content: "直接覆盖应拒绝",
    }),
  );

  // Agent proposal with existing key (even omitting scope) creates a pending revision.
  const proposed = memory.add(
    "main",
    {
      key: "gpu_servers_conventions",
      content: "GPU 服务器默认使用 cuda:0\n训练任务前先检查 nvidia-smi",
    },
    "run_rev_1",
  );
  assert.equal(proposed.id, original.id);
  assert.equal(proposed.status, "confirmed");
  assert.equal(proposed.content, "GPU 服务器默认使用 cuda:0");
  assert.equal(
    proposed.pendingContent,
    "GPU 服务器默认使用 cuda:0\n训练任务前先检查 nvidia-smi",
  );
  assert.equal(
    memory.page("main", { status: "proposed" }).items.some((m) => m.id === original.id),
    true,
  );

  // Confirming applies the revision and increments revision.
  const confirmed = memory.change("main", "confirm", {
    id: original.id,
    expectedRevision: proposed.revision,
  });
  assert.ok("content" in confirmed);
  assert.equal(confirmed.revision, original.revision + 1);
  assert.equal(
    confirmed.content,
    "GPU 服务器默认使用 cuda:0\n训练任务前先检查 nvidia-smi",
  );
  assert.equal(confirmed.pendingContent, undefined);
  assert.equal(memory.recall("main", { query: "nvidia" }).total, 1);

  // Another revision can be dismissed without losing the confirmed content.
  const second = memory.add(
    "main",
    {
      scope: "private",
      key: "gpu_servers_conventions",
      content: "临时修订建议",
    },
    "run_rev_2",
  );
  assert.equal(second.pendingContent, "临时修订建议");
  const dismissed = memory.change("main", "dismiss", {
    id: original.id,
    expectedRevision: second.revision,
  });
  assert.ok("content" in dismissed);
  assert.equal(dismissed.pendingContent, undefined);
  assert.equal(
    dismissed.content,
    "GPU 服务器默认使用 cuda:0\n训练任务前先检查 nvidia-smi",
  );
});
