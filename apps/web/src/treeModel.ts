import type { Tree, Node } from "../../../packages/behavior/index.ts";
import type { Entry } from "../../../packages/behavior/root.ts";
import type { LeafStats } from "../../../packages/behavior/activity.ts";
import { branches, type Parent } from "../../../packages/contracts/behavior.ts";
import type { Item } from "./api";
import { kinds, summary } from "./TreeNodes";
import { triggerTitle, type Draft } from "./treeDraft";
import { summarizeTree } from "./treeActivity";

export type Definition = ReturnType<Tree["overview"]>;
export type Edit = {
  draft: Draft;
  path: number[];
  creating: boolean;
  under: string;
  keyword?: string;
};
export type TreeItem = {
  id: string;
  type: string;
  title: string;
  detail: string;
  parent?: string;
  group?: Parent;
  customStart?: number;
  entry?: Entry;
  draft?: Draft;
  path?: number[];
  children?: TreeItem[];
  stats?: LeafStats;
  subtree?: { total: number; uses: number };
  enabled?: boolean;
  preview?: boolean;
  folded?: number;
  match?: boolean;
  order?: number;
};
const descriptions: Record<Parent, string> = {
  root: "各子节点独立判断，匹配的自定义节点优先处理事件。",
  safety: "决定哪些操作需要你的批准。",
  context_assembly: "选择回复时用到的资料。",
  dispatch: "按顺序匹配，首个匹配的节点负责处理消息。",
  self_maintenance: "处理到期事项和操作结果。",
};

export function nodeId(draft: Draft, path: number[]) {
  return [draft.id ?? "preview", ...path].join(".");
}

export function buildTree(definition: Definition, skills: Item[], edit?: Edit) {
  const byId = new Map<string, TreeItem>();
  const root: TreeItem = {
    id: definition.id,
    type: definition.type,
    title: definition.title,
    detail: descriptions.root,
    group: "root",
    customStart: definition.customStart,
    children: [],
  };
  function custom(draft: Draft, enabled = true): TreeItem {
    function build(node: Node, path: number[]): TreeItem {
      const id = nodeId(draft, path);
      const detail = summary(node, skills);
      const name = kinds[node.type][0];
      return {
        id,
        type: node.type,
        path,
        draft,
        enabled,
        title: path.length
          ? node.label || name
          : draft.title.trim() || "新节点",
        detail: path.length
          ? detail
          : `${triggerTitle(draft.spec)} · ${name} · ${detail}`,
        stats: definition.activity[node.leafId],
        preview: edit?.creating && id === nodeId(edit.draft, edit.path),
        children: node.children?.map((child, index) =>
          build(child, [...path, index]),
        ),
      };
    }
    return build(draft.spec.root, []);
  }
  function entryItem(entry: Entry): TreeItem {
    if (entry.rule)
      return custom(entry.rule as unknown as Draft, entry.enabled);
    return {
      id: entry.id,
      title: entry.title,
      detail: entry.description,
      type: entry.node?.type ?? (entry.fields ? "inject" : entry.id),
      entry,
      enabled: entry.enabled,
      stats: definition.activity[entry.id],
    };
  }
  for (const branch of definition.children) {
    root.children!.push(
      branch.kind === "custom"
        ? entryItem(branch)
        : {
            id: branch.id,
            type: branch.type,
            title: branch.title,
            detail: descriptions[branch.id],
            group: branch.id,
            customStart: branch.customStart,
            children: branch.children.map(entryItem),
          },
    );
  }
  if (edit) {
    const { draft } = edit;
    const groups = [root, ...root.children!.filter((item) => item.group)];
    const source = groups.find((group) =>
      group.children!.some((item) => item.id === draft.id),
    );
    const parent = groups.find((group) => group.id === draft.spec.parent)!;
    const old = source?.children!.find((item) => item.id === draft.id);
    const siblings = parent.children!;
    const preview = custom(draft, old?.enabled);
    if (source === parent && old?.draft?.spec.order === draft.spec.order) {
      siblings[siblings.indexOf(old!)] = preview;
    } else {
      if (old) source!.children!.splice(source!.children!.indexOf(old), 1);
      let index = parent.customStart!;
      while (
        siblings[index]?.draft &&
        siblings[index].draft!.spec.order <= draft.spec.order
      )
        index++;
      siblings.splice(index, 0, preview);
    }
  }
  function index(node: TreeItem) {
    byId.set(node.id, node);
    node.children?.forEach((child, position) => {
      child.parent = node.id;
      if (
        ["selector", "sequence"].includes(node.type) &&
        node.children!.length > 1
      )
        child.order = position + 1;
      index(child);
    });
  }
  index(root);
  const totals = summarizeTree(root);
  const customCount = [...byId.values()].filter((node) => node.draft).length;
  return { root, byId, ...totals, customCount };
}
export type Model = ReturnType<typeof buildTree>;
export function ancestors(model: Model, id?: string) {
  const ids = new Set<string>();
  while (id) {
    ids.add(id);
    id = model.byId.get(id)?.parent;
  }
  return ids;
}
export function acceptsChildren(item: TreeItem) {
  return !!item.group || (!!item.draft && branches.includes(item.type));
}
export function projectTree(
  model: Model,
  search: string,
  custom: boolean,
  folds: Set<string>,
  reveal: Set<string>,
) {
  const query = search.trim().toLowerCase();
  function project(item: TreeItem): TreeItem | undefined {
    const match =
      !!query &&
      `${item.title} ${item.detail} ${item.draft?.spec.on ?? ""}`
        .toLowerCase()
        .includes(query);
    const children = item.children?.map(project).filter((child) => !!child);
    const keep = reveal.has(item.id) || item.preview || children?.length;
    if (query && !match && !keep) return;
    if (custom && !query && !item.draft && !keep) return;
    if (!reveal.has(item.id) && children?.length && folds.has(item.id))
      return { ...item, folded: item.subtree!.total - 1, children: undefined };
    return { ...item, match, children };
  }
  return project(model.root);
}
