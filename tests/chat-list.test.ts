import test from "node:test";
import assert from "node:assert/strict";
import { buildChatTree } from "../apps/web/src/chat/chatList.ts";
import type { Item } from "../apps/web/src/api/api.ts";

function makeChat(
  fields: Partial<Item> & { id: string; title: string },
): Item {
  return {
    kind: "conversation",
    conversationId: fields.id,
    created: fields.activity ?? 0,
    updated: fields.activity ?? 0,
    revision: 1,
    ...fields,
  };
}

test("buildChatTree groups sub-chats under parent and lifts parent by latest child activity", () => {
  const chats = [
    makeChat({ id: "main", title: "主对话", activity: 100 }),
    makeChat({ id: "newer", title: "较新顶层", activity: 500 }),
    makeChat({ id: "older", title: "较早父聊天", activity: 200 }),
    makeChat({ id: "child", title: "活跃子聊天", parentId: "older", activity: 800 }),
    makeChat({ id: "pinned", title: "置顶聊天", pinned: true, activity: 50 }),
    makeChat({ id: "archived", title: "已归档", archived: true, activity: 999 }),
  ];

  const tree = buildChatTree(chats);
  assert.deepEqual(
    tree.roots.map((r) => r.id),
    ["main", "pinned", "older", "newer"],
  );
  assert.deepEqual(
    tree.children.get("older")?.map((r) => r.id),
    ["child"],
  );
  assert.deepEqual(
    tree.flat.map((r) => r.id),
    ["main", "pinned", "older", "child", "newer"],
  );
});

test("buildChatTree omits collapsed children from flat navigation order", () => {
  const chats = [
    makeChat({ id: "main", title: "主对话", activity: 100 }),
    makeChat({ id: "sub-1", title: "子聊天 1", parentId: "main", activity: 200 }),
    makeChat({ id: "other", title: "其他聊天", activity: 150 }),
  ];

  const tree = buildChatTree(chats, { collapsed: { main: true } });
  assert.deepEqual(
    tree.flat.map((r) => r.id),
    ["main", "other"],
  );
});

test("buildChatTree flattens matches on search and promotes orphan sub-chats on project filter", () => {
  const chats = [
    makeChat({ id: "parent", title: "默认项目父聊天", projectId: "default", activity: 300 }),
    makeChat({ id: "child", title: "专项子聊天", parentId: "parent", projectId: "proj-a", activity: 400 }),
  ];

  const byProject = buildChatTree(chats, { projectId: "proj-a" });
  assert.deepEqual(
    byProject.roots.map((r) => r.id),
    ["child"],
  );
  assert.equal(byProject.children.size, 0);

  const byQuery = buildChatTree(chats, { query: "专项" });
  assert.deepEqual(
    byQuery.roots.map((r) => r.id),
    ["child"],
  );
  assert.deepEqual(
    byQuery.flat.map((r) => r.id),
    ["child"],
  );
});
