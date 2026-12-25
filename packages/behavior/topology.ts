import { isModelStage } from "../contracts/learning.ts";
import {
  isTriggerPhase,
  type TriggerPhase,
} from "../contracts/behavior.ts";
import {
  editableNodeFields,
  isNodeCategory,
  isNodeFieldAllowed,
  isNodeType,
  nodeAllowedInPhase,
  nodeDefaults,
  nodeSpecs,
  type NodeType,
} from "../contracts/nodes.ts";
import { treeEdit } from "../contracts/tree.ts";
import type { Store } from "../storage/index.ts";
import { ensure, uid } from "../storage/index.ts";
import { assignLeafIds, type TreeActivity } from "./activity.ts";
import { validateGuard, validateTree, type Node } from "./evaluator.ts";
import { entries, type Entry } from "./root.ts";
import { seedNodeIds } from "./seed.ts";
import { validateSkills } from "./skillNodes.ts";
import { recordTree, treeFormat } from "./versions.ts";

export type TreeEditContext = {
  store: Store;
  requireAgent: (name: string, background: boolean) => void;
  resolveMemory: (ref: string) => string;
  activity: TreeActivity;
};

export function configurable(root: Entry, id: string) {
  const item = [...entries(root)].find((item) => item.id === id);
  ensure(item && !item.locked && item.invariant !== "hard", "该节点不可更改");
  return item;
}
export function changeTree(
  store: Store,
  revision: number,
  mutate: (
    root: Entry,
    settings: Record<string, any>,
  ) => string | { nodeId: string; targetId?: string; action?: "save" | "delete" } | void,
) {
  const state = store.need("bot_tree", "treeSettings");
  ensure(revision === state.version, "行为树已变更，请刷新", 409);
  const outcome = mutate(state.root, state);
  validateTree(state.root as Node, "event", { entry: true });
  const nodeId = typeof outcome === "string" ? outcome : outcome?.nodeId;
  const targetId =
    typeof outcome === "string" ? outcome : (outcome?.targetId ?? outcome?.nodeId ?? "root");
  const action =
    typeof outcome === "object" && outcome?.action ? outcome.action : "save";
  const version = revision + 1;
  const { root, limits, tombstones = [] } = state;
  const saved = store.tx(() => {
    const commit = recordTree(
      store,
      { root, limits, tombstones },
      targetId,
      action,
    );
    return store.put(
      "treeSettings",
      { root, limits, format: treeFormat, tombstones, version, commit },
      "bot_tree",
      state.revision,
    );
  });
  return nodeId ? { ...saved, nodeId } : saved;
}

function inheritedContext(root: Entry, item: Entry) {
  const list = [...entries(root)];
  const parentOf = (node: Entry) =>
    list.find((p) => p.children?.includes(node));
  let cur: Entry | undefined = item;
  let phase: string | undefined;
  let on: string | undefined;
  while (cur) {
    phase ??= cur.phase;
    on ??= cur.on;
    cur = parentOf(cur);
  }
  return { phase: phase ?? "event", on };
}

function hydrateEntry(node: Node, title?: string): Entry {
  const { children, label, ...rest } = node;
  return {
    ...rest,
    id: uid("node"),
    type: node.type,
    invariant: "soft",
    title:
      title ||
      (typeof rest.title === "string" && rest.title.trim()
        ? rest.title
        : undefined) ||
      (typeof label === "string" && label.trim() ? label.trim() : undefined),
    description: "",
    enabled: true,
    ...(children
      ? { children: children.map((child) => hydrateEntry(child)) }
      : {}),
  };
}

function bindMemories(node: Node, resolveMemory: (ref: string) => string) {
  if (node.type === "inject" && node.memory)
    node.memory = node.memory.map(resolveMemory);
  for (const child of node.children ?? []) bindMemories(child, resolveMemory);
}

function inspectTree(root: Entry) {
  const inspect = (n: Entry, depth: number) => {
    ensure(depth <= 12, "组合节点嵌套过深");
    if (n.wrapper && n.type !== "selector" && (n.children?.length ?? 0) > 1) {
      const reviews = [...entries(n)].filter(
        (child) =>
          !!child.builtin && isModelStage(child.builtin),
      );
      ensure(reviews.length < 2, "请用选择节点组合记忆整合和技能与规则演化");
    }
    for (const child of n.children ?? []) inspect(child, depth + 1);
  };
  inspect(root, 0);
  ensure([...entries(root)].length <= 128, "组合节点数量过多");
}

function applyUpdate(
  root: Entry,
  item: Entry,
  edit: Extract<ReturnType<typeof treeEdit.parse>, { op: "update" }>,
  ctx?: TreeEditContext,
) {
  const context = inheritedContext(root, item);
  const phase = (isTriggerPhase(context.phase) ? context.phase : "event") as TriggerPhase;
  const nextType = edit.type ?? item.type;
  if (edit.type && edit.type !== item.type) {
    ensure(isNodeType(nextType), "不支持的节点类型");
    ensure(!item.mount, "固定分组不可更改节点类型");
    ensure(
      nodeAllowedInPhase(nextType, phase),
      "请为当前运行阶段选择合适的节点类型",
    );
    for (const key of editableNodeFields()) {
      if (key === "type" || isNodeFieldAllowed(nextType, key)) continue;
      delete item[key];
    }
    delete item.builtin;
    const kind = nodeSpecs[nextType as NodeType].childKind;
    if (kind === "none") {
      delete item.children;
    } else {
      if (!item.children?.length) {
        item.children = [
          {
            id: uid("node"),
            type: "condition",
            path: context.on === "clock.tick" ? "busy" : "event.text",
            op: context.on === "clock.tick" ? "eq" : "contains",
            value: context.on === "clock.tick" ? false : "",
            description: "",
            enabled: true,
          },
        ];
      } else if (kind === "one") {
        item.children = [item.children[0]];
      }
      Object.assign(item, structuredClone(nodeDefaults(nextType)));
    }
    item.type = nextType;
  }
  if (edit.title !== undefined) {
    if (!edit.title) delete item.title;
    else item.title = edit.title;
  }
  if (edit.description !== undefined) item.description = edit.description;
  if (edit.on !== undefined) {
    if (edit.on === null) delete item.on;
    else item.on = edit.on;
  }
  if (edit.when !== undefined) {
    if (edit.when === null) delete item.when;
    else item.when = edit.when;
  }
  if (edit.template !== undefined) {
    ensure(isNodeFieldAllowed(item.type, "template"), "该节点不支持内容模板");
    item.template = edit.template;
  }
  if (edit.titleTemplate !== undefined) {
    ensure(isNodeFieldAllowed(item.type, "titleTemplate"), "请为提醒节点填写标题");
    if (!edit.titleTemplate) delete item.titleTemplate;
    else item.titleTemplate = edit.titleTemplate;
  }
  if (edit.reason !== undefined) {
    ensure(isNodeFieldAllowed(item.type, "reason"), "请为助手节点填写要求");
    item.reason = edit.reason;
  }
  if (edit.agent !== undefined) {
    ensure(
      item.type === "agent" ||
        (item.type === "skill" &&
          !!item.builtin &&
          isModelStage(item.builtin)),
      "请选择助手节点",
    );
    const effectiveOn = item.on ?? context.on;
    if (edit.agent === null) {
      delete item.agent;
      delete item.model;
      delete item.effort;
    } else {
      ctx?.requireAgent(edit.agent, effectiveOn !== "message.received");
      item.agent = edit.agent;
    }
  }
  if (edit.model !== undefined) {
    ensure(
      item.type === "agent" ||
        (item.type === "skill" &&
          !!item.builtin &&
          isModelStage(item.builtin)),
      "请选择助手节点",
    );
    if (edit.model) item.model = edit.model;
    else delete item.model;
  }
  if (edit.effort !== undefined) {
    ensure(
      item.type === "agent" ||
        (item.type === "skill" &&
          !!item.builtin &&
          isModelStage(item.builtin)),
      "请选择助手节点",
    );
    if (edit.effort) item.effort = edit.effort;
    else delete item.effort;
  }
  if (edit.policy !== undefined) {
    ensure(isNodeFieldAllowed(item.type, "policy"), "请选择并行节点");
    item.policy = edit.policy;
  }
  if (edit.seconds !== undefined) {
    ensure(isNodeFieldAllowed(item.type, "seconds"), "请选择限时或冷却节点");
    item.seconds = edit.seconds;
  }
  if (edit.count !== undefined) {
    ensure(isNodeFieldAllowed(item.type, "count"), "请选择重试节点");
    item.count = edit.count;
  }
  if (edit.target !== undefined) {
    ensure(item.type === "stop", "请选择停止节点");
    item.target = edit.target;
  }
  if (edit.providers !== undefined) {
    ensure(item.type === "inject", "资料来源只能用于补充资料节点");
    if (!edit.providers) delete item.providers;
    else item.providers = edit.providers;
  }
  if (edit.memory !== undefined) {
    ensure(item.type === "inject", "引用记忆只能用于补充资料节点");
    if (!edit.memory) delete item.memory;
    else item.memory = ctx ? edit.memory.map(ctx.resolveMemory) : edit.memory;
  }
  if (edit.skillId !== undefined) {
    ensure(item.type === "skill", "请选择技能节点");
    delete item.builtin;
    item.skillId = edit.skillId;
  }
  if (edit.output !== undefined) {
    ensure(isNodeFieldAllowed(item.type, "output"), "请选择技能或助手节点");
    if (!edit.output) delete item.output;
    else item.output = edit.output;
  }
  if (
    edit.path !== undefined ||
    edit.comparison !== undefined ||
    edit.value !== undefined ||
    edit.ref !== undefined
  ) {
    ensure(item.type === "condition", "请选择条件节点");
    if (edit.path !== undefined) item.path = edit.path;
    if (edit.comparison !== undefined) item.op = edit.comparison;
    if (edit.ref !== undefined) {
      if (edit.ref === null) delete item.ref;
      else {
        item.ref = edit.ref;
        delete item.value;
      }
    }
    if (edit.value !== undefined) {
      item.value = edit.value;
      delete item.ref;
    }
  }
  if (item.type === "skill" && !item.builtin) {
    ensure(
      typeof item.skillId === "string" && item.skillId.trim(),
      "请为技能节点选择技能",
    );
    if (ctx) validateSkills(ctx.store, item);
  }
  if (item.type === "remind" || item.type === "message")
    ensure(typeof item.template === "string", "缺少内容模板");
  if (item.type === "inject" && !item.providers?.length && !item.memory?.length)
    ensure(typeof item.template === "string", "缺少内容模板");
  inspectTree(root);
  return item.id;
}

export function editTree(
  root: Entry,
  id: string,
  input: unknown,
  ctx?: TreeEditContext,
  settings?: Record<string, any>,
) {
  const edit = treeEdit.parse(input);
  const item = configurable(root, id);
  const list = [...entries(root)];
  const parentOf = (node: Entry) =>
    list.find((p) => p.children?.includes(node));
  const parent = parentOf(item);
  if (edit.op === "guard") {
    if (edit.when) item.when = validateGuard(edit.when);
    else delete item.when;
    return id;
  }
  if (edit.op === "update") return applyUpdate(root, item, edit, ctx);
  if (edit.op === "add") {
    ensure(
      !item.mount &&
        Array.isArray(item.children) &&
        isNodeCategory(item.type, "branch"),
      "请选择可添加子节点的组合节点",
    );
    const { phase, on } = inheritedContext(root, item);
    const clone = structuredClone(edit.node) as Node;
    const agents = validateTree(clone, phase);
    if (ctx) {
      for (const agent of agents)
        ctx.requireAgent(agent, on !== "message.received");
      validateSkills(ctx.store, clone);
      bindMemories(clone, ctx.resolveMemory);
    }
    assignLeafIds(clone);
    const added = hydrateEntry(clone, edit.title);
    const index = edit.index ?? item.children.length;
    ensure(index <= item.children.length, "请选择有效的位置");
    const protectedOrder = new Map(
      item.children.flatMap((child, i) =>
        child.locked || child.lockedPosition ? [[child, i] as const] : [],
      ),
    );
    item.children.splice(index, 0, added);
    for (const [child, i] of protectedOrder)
      ensure(item.children[i] === child, "固定节点保持执行顺序");
    inspectTree(root);
    return added.id;
  }
  ensure(parent, "根节点不可移动或移除");
  const siblings = parent.children!;
  const index = siblings.indexOf(item);
  ensure(!item.lockedPosition, "该节点保持执行顺序");
  if (edit.op === "remove") {
    ensure(!item.mount, "固定分组不可移除");
    ensure(
      parent.mount || siblings.length > 1,
      "组合节点至少保留一个子节点",
    );
    siblings.splice(index, 1);
    if (parent.customStart !== undefined && index < parent.customStart)
      parent.customStart = Math.max(0, parent.customStart - 1);
    const removedSeeds: string[] = [];
    for (const removed of entries(item)) {
      ctx?.activity.clear(removed.id);
      if (seedNodeIds.has(removed.id)) removedSeeds.push(removed.id);
    }
    if (settings && removedSeeds.length)
      settings.tombstones = [
        ...new Set([...(settings.tombstones ?? []), ...removedSeeds]),
      ];
    inspectTree(root);
    return { nodeId: parent.id, targetId: item.id, action: "delete" as const };
  }
  if (edit.op === "wrap") {
    const wrapper: Entry = {
      id: uid("group"),
      title: edit.title,
      type: edit.type,
      invariant: "soft",
      description: "",
      enabled: true,
      wrapper: true,
      children: [item],
      ...structuredClone(nodeDefaults(edit.type)),
    };
    if (edit.type === "cooldown")
      wrapper.seconds = edit.seconds ?? nodeDefaults(edit.type).seconds;
    if (edit.type === "parallel") wrapper.policy = "collect";
    siblings.splice(index, 1, wrapper);
    inspectTree(root);
    return wrapper.id;
  }
  if (edit.op === "unwrap") {
    ensure(item.wrapper, "请选择自定义组合节点");
    const first = item.children![0].id;
    siblings.splice(index, 1, ...item.children!);
    if (parent.customStart !== undefined && index < parent.customStart)
      parent.customStart += item.children!.length - 1;
    inspectTree(root);
    return first;
  }
  const target = list.find((n) => n.id === edit.parent);
  ensure(
    target?.children && isNodeCategory(target.type, "branch"),
    "请选择组合节点",
  );
  // Movement inside an execution scope preserves the required ancestor checks.
  const boundary = (node: Entry) => {
    while (node.wrapper) node = parentOf(node)!;
    return node;
  };
  ensure(
    boundary(target) === boundary(parent) &&
      ![...entries(item)].includes(target),
    "请选择同一分支中的上级节点",
  );
  const parentKind = isNodeType(parent.type)
    ? nodeSpecs[parent.type].childKind
    : "none";
  ensure(
    target === parent || (siblings.length > 1 && parentKind === "many"),
    "组合节点至少保留一个子节点",
  );
  const anchor = boundary(parent);
  const tail = anchor.customStart === anchor.children!.length;
  const protectedOrder = new Map(
    anchor.children!.flatMap((child, i) =>
      child.locked || child.lockedPosition ? [[child, i] as const] : [],
    ),
  );
  siblings.splice(index, 1);
  ensure(edit.index <= target.children.length, "请选择有效的位置");
  target.children.splice(edit.index, 0, item);
  for (const [child, i] of protectedOrder)
    ensure(anchor.children![i] === child, "固定节点保持执行顺序");
  if (tail) anchor.customStart = anchor.children!.length;
  inspectTree(root);
  return id;
}
