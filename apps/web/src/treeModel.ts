import {
  ruleRequirements,
  type Guard,
} from "../../../packages/contracts/tree.ts";
import type { Tree, Node } from "../../../packages/behavior/index.ts";
import type { Entry } from "../../../packages/behavior/root.ts";
import type { LeafStats } from "../../../packages/behavior/activity.ts";
import { branches, type Parent } from "../../../packages/contracts/behavior.ts";
import type { Item } from "./api";
import { nodeKinds } from "./treeKinds";
import { builtinNodeNames } from "./treeNames";
import { summary } from "./TreeNodes";
import type { Draft } from "./treeDraft";
import { triggerTitle, type ConditionResources } from "./treeConditions";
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
  requires?: Guard;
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
  root: "优先检查安全与审批、装配增量上下文，接着进行事件调度，空闲时执行自我维护。",
  safety: "管理权限审批。",
  context_assembly: "按场景与隐私边界注入可选资料和工作指引。",
  dispatch: "按优先级顺序匹配，首个命中的分支负责响应事件。",
  self_maintenance: "空闲时开展自主学习与操作后维护。",
};

export function nodeId(draft: Draft, path: number[]) {
  return [draft.id ?? "preview", ...path].join(".");
}

function ruleDraft(rule: Item): Draft {
  return {
    id: rule.id,
    revision: rule.revision,
    version: rule.version,
    enabled: rule.enabled,
    disabledReason: rule.disabledReason,
    title: rule.title,
    spec: rule.spec,
  };
}

const builtinNames: Record<string, string> = builtinNodeNames;

function builtinEntryName(id: string) {
  return Object.hasOwn(builtinNames, id) ? builtinNames[id] : undefined;
}

export function buildTree(
  definition: Definition,
  skills: Item[],
  edit?: Edit,
  resources?: ConditionResources,
) {
  const byId = new Map<string, TreeItem>();
  function custom(draft: Draft, enabled = true, requires?: Guard): TreeItem {
    function build(node: Node, path: number[]): TreeItem {
      const id = nodeId(draft, path);
      const detail = summary(node, skills, definition.limits, resources);
      const name = nodeKinds[node.type].name;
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
          : `${triggerTitle(draft.spec)} · ${detail}`,
        stats: definition.activity[node.leafId],
        preview: edit?.creating && id === nodeId(edit.draft, edit.path),
        children: node.children?.map((child, index) =>
          build(child, [...path, index]),
        ),
      };
    }
    return { ...build(draft.spec.root, []), requires };
  }
  function entryItem(entry: Entry): TreeItem {
    if (entry.rule)
      return custom(ruleDraft(entry.rule), entry.enabled, entry.requires);
    const { type, description } = entry;
    return {
      id: entry.id,
      title: entry.title ?? builtinEntryName(entry.id) ?? nodeKinds[type].name,
      detail:
        description ||
        (entry.mount ? descriptions[entry.mount] : nodeKinds[type].description),
      type,
      group: entry.mount,
      customStart: entry.customStart,
      children: entry.children?.map(entryItem),
      entry,
      requires: entry.requires,
      enabled: entry.enabled,
      stats: definition.activity[entry.id],
    };
  }
  const root = entryItem(definition);
  if (edit) {
    const { draft } = edit;
    const groups = [root, ...root.children!.filter((item) => item.group)];
    const source = groups.find((group) =>
      group.children!.some((item) => item.id === draft.id),
    );
    const parent = groups.find((group) => group.id === draft.spec.parent)!;
    const old = source?.children!.find((item) => item.id === draft.id);
    const siblings = parent.children!;
    const preview = custom(
      draft,
      old?.enabled,
      ruleRequirements(definition, parent.entry!, draft.spec.phase),
    );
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
  const customCount = [...byId.values()].filter(
    (node) => node.draft && !node.path?.length,
  ).length;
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
export function isHardNode(item: TreeItem) {
  return !!item.entry && (item.entry.invariant === "hard" || !!item.entry.locked);
}
export function acceptsChildren(item: TreeItem) {
  return (
    !!item.group ||
    (!!item.entry && !isHardNode(item) && branches.includes(item.type)) ||
    (!!item.draft && branches.includes(item.type))
  );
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
      `${item.title} ${nodeKinds[item.type].name} ${item.detail} ${item.draft?.spec.on ?? ""}`
        .toLowerCase()
        .includes(query);
    const children = item.children
      ?.map(project)
      .filter((child): child is TreeItem => !!child);
    const keep = reveal.has(item.id) || item.preview || !!children?.length;
    if (query && !match && !keep) return;
    if (custom && !query && !item.draft && !keep) return;
    if (
      !query &&
      !reveal.has(item.id) &&
      children?.length &&
      folds.has(item.id)
    )
      return {
        ...item,
        match,
        folded: (item.subtree?.total ?? item.children?.length ?? 1) - 1,
        children: undefined,
      };
    return { ...item, match, children };
  }
  return project(model.root);
}
