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
  assert.equal(nextCore.s.need(approve.id).status, "pending");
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
  for (const direction of ["radial", "down", "right", "up"] as const) {
    const { nodes } = treeLayout(root, direction);
    assert.equal(nodes.size, 25);
    if (direction === "right") {
      assert.ok(nodes.get("root")!.x < nodes.get("b0")!.x);
      assert.ok(nodes.get("b0")!.y < nodes.get("b1")!.y);
    } else if (direction !== "radial") {
      assert.equal(
        nodes.get("root")!.y < nodes.get("b0")!.y,
        direction === "down",
      );
      assert.ok(nodes.get("b0")!.x < nodes.get("b1")!.x);
    } else {
      const center = nodes.get("root")!;
      const angles = root.children.map((child) => {
        const node = nodes.get(child.id)!;
        return Math.atan2(node.y - center.y, node.x - center.x);
      });
      const turn = 2 * Math.PI;
      const clockwise = angles.map(
        (angle) => (angle - angles[0] + turn) % turn,
      );
      assert.deepEqual(
        clockwise,
        clockwise.toSorted((left, right) => left - right),
      );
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
