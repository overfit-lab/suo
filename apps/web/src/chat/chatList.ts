import type { Item } from "../api/api";

export type ChatTree = {
  roots: Item[];
  children: Map<string, Item[]>;
  flat: Item[];
};

export function latestActivity(
  row: Item,
  children: Map<string, Item[]>,
): number {
  let latest = row.activity || row.created || 0;
  for (const child of children.get(row.id) ?? []) {
    const at = latestActivity(child, children);
    if (at > latest) latest = at;
  }
  return latest;
}

export function buildChatTree(
  chats: Item[],
  {
    projectId = "",
    query = "",
    collapsed = {},
  }: {
    projectId?: string;
    query?: string;
    collapsed?: Record<string, boolean>;
  } = {},
): ChatTree {
  const normalized = query.trim().toLocaleLowerCase();
  const visible = chats.filter(
    (row) => !row.archived && (!projectId || row.projectId === projectId),
  );
  if (normalized) {
    const roots = visible.filter((row) =>
      row.title.toLocaleLowerCase().includes(normalized),
    );
    return { roots, children: new Map(), flat: roots };
  }
  const parents = new Set(visible.map((row) => row.id));
  const children = new Map<string, Item[]>();
  const roots = visible.filter((row) => {
    if (!row.parentId || !parents.has(row.parentId)) return true;
    const branch = children.get(row.parentId) ?? [];
    branch.push(row);
    children.set(row.parentId, branch);
    return false;
  });
  roots.sort(
    (a, b) =>
      Number(b.id === "main") - Number(a.id === "main") ||
      Number(!!b.pinned) - Number(!!a.pinned) ||
      latestActivity(b, children) - latestActivity(a, children),
  );
  const flat: Item[] = [];
  function visit(row: Item) {
    flat.push(row);
    if (!collapsed[row.id])
      for (const child of children.get(row.id) ?? []) visit(child);
  }
  roots.forEach(visit);
  return { roots, children, flat };
}
