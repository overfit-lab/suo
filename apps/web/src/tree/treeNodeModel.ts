import {
  defaultChildType,
  isNodeFieldAllowed,
  isNodeType,
  nodeSpecs,
  triggerPhaseIds,
  type NodeSpec,
  type NodeType,
  type TriggerPhase,
} from "../../../../packages/contracts/nodes.ts";
import {
  isComparisonId,
  isProviderId,
  providerIds,
  type Comparison,
  type Guard,
  type TreeEdit,
} from "../../../../packages/contracts/tree.ts";
import { isStopTargetId } from "../../../../packages/contracts/behavior.ts";
import type { Node } from "../../../../packages/behavior/index.ts";
import type { Draft } from "./treeDraft.ts";

export const parallelPolicies = ["all", "any", "collect"] as const;
export type ParallelPolicy = (typeof parallelPolicies)[number];

export const nodeLimits = {
  retryMin: 0,
  retryMax: 3,
  secondsMin: 1,
  secondsMax: 2147483,
  memoryMin: 1,
  memoryMax: 24,
  memoryMaxLength: 350,
  maxDepth: 12,
  maxNodes: 128,
  outputPattern: /^[a-zA-Z][\w]{0,63}$/,
} as const;

export function isTriggerPhase(value: string): value is TriggerPhase {
  return triggerPhaseIds.some((phase) => phase === value);
}

function conditionDefaults(
  phase: string,
  trigger?: string,
): { path: string; op: Comparison; value: unknown } {
  if (trigger === "schedule.due")
    return { path: "event.scheduleId", op: "eq", value: "" };
  if (trigger === "clock.tick")
    return { path: "busy", op: "eq", value: false };
  if (phase.includes("action"))
    return { path: "action.name", op: "eq", value: "" };
  return { path: "event.text", op: "contains", value: "" };
}

export function nodeDefaults(type: NodeType): Record<string, unknown> {
  const spec: NodeSpec = nodeSpecs[type];
  const defaults: Record<string, unknown> = { ...spec.defaults };
  if (isNodeFieldAllowed(type, "template") && defaults.template === undefined)
    defaults.template = "";
  if (isNodeFieldAllowed(type, "reason") && defaults.reason === undefined)
    defaults.reason = "";
  return defaults;
}

export function createNode(
  type: string,
  phase: string,
  previous?: Node,
  trigger?: string,
): Node {
  if (!isNodeType(type)) throw new Error(`未知节点类型：${type}`);
  const spec = nodeSpecs[type];
  const node: Node = { type, ...nodeDefaults(type) };
  if (type === "condition") Object.assign(node, conditionDefaults(phase, trigger));
  if (spec.childKind !== "none") {
    if (previous) {
      node.children =
        spec.childKind === "many" &&
        isNodeType(previous.type) &&
        nodeSpecs[previous.type].category === "branch"
          ? (previous.children ?? [previous])
          : [previous];
    } else {
      node.children = [createNode(defaultChildType(type), phase, undefined, trigger)];
    }
  }
  return node;
}

export function nodeDraftFromEntry(entry: Record<string, any>): Node {
  const node: Node = { type: entry.type };
  if (!isNodeType(entry.type)) return node;
  for (const field of nodeSpecs[entry.type].fields) {
    if (["title", "description", "when", "on", "guard", "agent", "model", "effort"].includes(field))
      continue;
    if (entry[field] !== undefined) node[field] = structuredClone(entry[field]);
  }
  if (entry.builtin !== undefined) node.builtin = entry.builtin;
  return node;
}

function leafIssues(node: Node): string[] {
  const issues: string[] = [];
  if (node.type === "condition") {
    if (typeof node.path !== "string" || !node.path.trim())
      issues.push("请选择判断字段");
    if (!isComparisonId(node.op)) issues.push("请选择判断方式");
    if (
      node.ref !== undefined &&
      (typeof node.ref !== "string" || !node.ref.trim())
    )
      issues.push("请选择对比字段");
    if (node.op === "in" && !node.ref && !Array.isArray(node.value))
      issues.push("请填写备选值列表");
  }
  if (node.type === "retry") {
    const count = node.count ?? 1;
    if (
      !Number.isInteger(count) ||
      count < nodeLimits.retryMin ||
      count > nodeLimits.retryMax
    )
      issues.push("重试次数应为 0 至 3 次");
  }
  if (node.type === "timeout" || node.type === "cooldown") {
    const seconds = node.seconds ?? 60;
    if (
      typeof seconds !== "number" ||
      !Number.isFinite(seconds) ||
      seconds < nodeLimits.secondsMin ||
      seconds > nodeLimits.secondsMax
    )
      issues.push("请填写有效时长");
  }
  if (node.type === "remind" || node.type === "message") {
    if (typeof node.template !== "string" || !node.template.trim())
      issues.push("请填写内容模板");
  }
  if (node.type === "inject") {
    const providers = node.providers;
    if (providers !== undefined) {
      if (
        !Array.isArray(providers) ||
        providers.length < 1 ||
        providers.length > providerIds.length ||
        !providers.every(
          (value) => typeof value === "string" && isProviderId(value),
        )
      )
        issues.push("请选择资料来源");
    }
    const memory = node.memory;
    if (memory !== undefined) {
      if (
        !Array.isArray(memory) ||
        memory.length < nodeLimits.memoryMin ||
        memory.length > nodeLimits.memoryMax ||
        !memory.every(
          (value) =>
            typeof value === "string" &&
            value.length >= 1 &&
            value.length <= nodeLimits.memoryMaxLength,
        )
      )
        issues.push("请选择引用记忆");
    }
    if (
      !node.providers?.length &&
      !node.memory?.length &&
      (typeof node.template !== "string" || !node.template.trim())
    )
      issues.push("请填写补充资料内容");
  }
  if (
    node.type === "skill" &&
    !node.builtin &&
    (typeof node.skillId !== "string" || !node.skillId.trim())
  )
    issues.push("请选择技能");
  if (node.output !== undefined) {
    if (
      !isNodeFieldAllowed(node.type, "output") ||
      typeof node.output !== "string" ||
      !nodeLimits.outputPattern.test(node.output)
    )
      issues.push("请填写有效的结果名称");
  }
  if (node.agent !== undefined) {
    if (
      node.type !== "agent" ||
      typeof node.agent !== "string" ||
      !node.agent.trim()
    )
      issues.push("请选择执行助手");
  }
  if (
    node.type === "stop" &&
    node.target !== undefined &&
    !isStopTargetId(node.target)
  )
    issues.push("请选择停止范围");
  if (
    node.type === "parallel" &&
    node.policy !== undefined &&
    !parallelPolicies.some((policy) => policy === node.policy)
  )
    issues.push("请选择并行完成条件");
  if (
    node.type !== "remind" &&
    node.titleTemplate !== undefined
  )
    issues.push("提醒标题仅用于提醒节点");
  return issues;
}

export function nodeIssues(
  node: Node,
  context: {
    phase?: string;
    trigger?: string;
    requireChildren?: boolean;
  } = {},
): string[] {
  const issues: string[] = [];
  let count = 0;
  function walk(current: Node, depth: number) {
    if (depth > nodeLimits.maxDepth) {
      issues.push("组合节点嵌套过深");
      return;
    }
    if (++count > nodeLimits.maxNodes) {
      issues.push("节点数量过多");
      return;
    }
    if (!current || typeof current !== "object" || typeof current.type !== "string") {
      issues.push("节点缺少类型");
      return;
    }
    if (!isNodeType(current.type)) {
      issues.push("不支持的节点类型");
      return;
    }
    issues.push(...leafIssues(current));
    if (
      context.phase &&
      isTriggerPhase(context.phase) &&
      !nodeSpecs[current.type].phases.includes(context.phase)
    )
      issues.push("当前触发阶段不可使用该节点");
    if (
      current.type === "stop" &&
      current.target !== undefined &&
      context.phase === "before_action"
    )
      issues.push("操作前阶段直接拒绝本次操作");
    const spec = nodeSpecs[current.type];
    if (context.requireChildren === false) return;
    if (spec.childKind === "none") {
      if (current.children !== undefined) issues.push("该节点不能包含子节点");
      return;
    }
    if (!Array.isArray(current.children) || !current.children.length) {
      issues.push("组合节点需要子节点");
      return;
    }
    if (spec.childKind === "one" && current.children.length !== 1)
      issues.push("装饰节点只能有一个子节点");
    for (const child of current.children) walk(child, depth + 1);
  }
  walk(node, 1);
  return [...new Set(issues)];
}

export function nodeUpdate(
  entry: Node,
  draft: Node,
  title: string,
  when: Guard | undefined,
): Extract<TreeEdit, { op: "update" }> {
  const update: Extract<TreeEdit, { op: "update" }> = { op: "update" };
  const typeChanged = draft.type !== entry.type;
  if (title.trim() !== (entry.title ?? ""))
    update.title = title.trim() || null;
  if (JSON.stringify(when) !== JSON.stringify(entry.when))
    update.when = when ?? null;
  if (typeChanged) update.type = draft.type;
  const changed = (field: string) =>
    typeChanged ||
    JSON.stringify(draft[field]) !== JSON.stringify(entry[field]);
  if (
    isNodeFieldAllowed(draft.type, "template") &&
    draft.template !== undefined &&
    changed("template")
  )
    update.template = draft.template;
  if (
    isNodeFieldAllowed(draft.type, "titleTemplate") &&
    changed("titleTemplate")
  )
    update.titleTemplate = draft.titleTemplate || null;
  if (isNodeFieldAllowed(draft.type, "reason") && changed("reason"))
    update.reason = draft.reason ?? "";
  if (
    isNodeFieldAllowed(draft.type, "policy") &&
    draft.policy !== undefined &&
    changed("policy")
  )
    update.policy = draft.policy;
  if (
    isNodeFieldAllowed(draft.type, "seconds") &&
    draft.seconds !== undefined &&
    changed("seconds")
  )
    update.seconds = draft.seconds;
  if (
    isNodeFieldAllowed(draft.type, "count") &&
    draft.count !== undefined &&
    changed("count")
  )
    update.count = draft.count;
  if (
    isNodeFieldAllowed(draft.type, "target") &&
    draft.target !== undefined &&
    changed("target") &&
    isStopTargetId(draft.target)
  )
    update.target = draft.target;
  if (isNodeFieldAllowed(draft.type, "providers") && changed("providers"))
    update.providers = draft.providers?.length ? draft.providers : null;
  if (isNodeFieldAllowed(draft.type, "memory") && changed("memory"))
    update.memory = draft.memory?.length ? draft.memory : null;
  if (
    isNodeFieldAllowed(draft.type, "skillId") &&
    !draft.builtin &&
    draft.skillId &&
    (typeChanged || draft.skillId !== entry.skillId)
  )
    update.skillId = draft.skillId;
  if (isNodeFieldAllowed(draft.type, "output") && changed("output"))
    update.output = draft.output || null;
  if (isNodeFieldAllowed(draft.type, "path")) {
    if (typeof draft.path === "string") update.path = draft.path;
    if (isComparisonId(draft.op)) update.comparison = draft.op;
    if (draft.ref !== undefined) update.ref = draft.ref || null;
    else if (draft.value !== undefined) update.value = draft.value;
    else if (entry.ref) update.ref = null;
  }
  return update;
}

export function draftIssues(
  draft: Draft,
  options: { requireTitle?: boolean } = {},
): string[] {
  const issues = nodeIssues(draft.spec.root, {
    phase: draft.spec.phase,
    trigger: draft.spec.on,
  });
  if (options.requireTitle && !draft.title.trim())
    issues.push("请填写规则名称");
  if (!draft.spec.on.trim()) issues.push("请选择触发时机");
  return issues;
}
