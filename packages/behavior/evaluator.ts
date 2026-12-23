import { isModelStage } from "../contracts/learning.ts";
import {
  defaultParent,
  isBranchId,
  isStopTargetId,
  isTriggerForPhase,
  isTriggerPhase,
  parentsFor,
  type Phase,
  type TriggerPhase,
} from "../contracts/behavior.ts";
import { isKnownFactPath } from "../contracts/facts.ts";
import {
  isNodeType,
  nodeAllowedInPhase,
  nodeDefaults,
  nodeFieldLimits,
  nodeSpecs,
  nodeTypeFields,
  type NodeType,
} from "../contracts/nodes.ts";
import {
  guardSchema,
  isBuiltinSkillId,
  isComparisonId,
  isProviderId,
  providerIds,
  type Comparison,
  type Guard,
} from "../contracts/tree.ts";
import { z } from "zod";
import { ensure } from "../storage/index.ts";
export type Node = { type: string; children?: Node[]; [key: string]: any };
export type Facts = Record<string, any>;
export function read(facts: Facts, path: string): unknown {
  return path
    .split(".")
    .reduce<any>(
      (value, key) =>
        value != null && Object.hasOwn(value, key) ? value[key] : undefined,
      facts,
    );
}
const operators: Record<Comparison, (left: any, right: any) => boolean> = {
  eq: (v, w) => v === w,
  ne: (v, w) => v !== w,
  gt: (v, w) => v > w,
  lt: (v, w) => v < w,
  gte: (v, w) => v >= w,
  lte: (v, w) => v <= w,
  contains: (v, w) =>
    (typeof v === "string" || Array.isArray(v)) && v.includes(w),
  in: (v, w) => Array.isArray(w) && w.includes(v),
  exists: (v) => v !== undefined,
};
export const conditionOperators = Object.keys(operators);

function validateGuardPaths(guard: Guard) {
  if ("all" in guard) {
    for (const child of guard.all) validateGuardPaths(child);
    return;
  }
  if ("any" in guard) {
    for (const child of guard.any) validateGuardPaths(child);
    return;
  }
  if ("not" in guard) return validateGuardPaths(guard.not);
  ensure(isKnownFactPath(guard.path), `请选择有效的事实字段：${guard.path}`);
  if (guard.ref !== undefined)
    ensure(isKnownFactPath(guard.ref), `请选择有效的比较字段：${guard.ref}`);
}

export function validateGuard(guard: Guard): Guard {
  const parsed = guardSchema.parse(guard);
  validateGuardPaths(parsed);
  return parsed;
}

function validateCondition(node: Node) {
  ensure(
    typeof node.path === "string" &&
      node.path.trim() &&
      isComparisonId(node.op),
    "条件路径或操作符无效",
  );
  const guard: Record<string, unknown> = { path: node.path, op: node.op };
  if (node.ref !== undefined) guard.ref = node.ref;
  if (node.value !== undefined) guard.value = node.value;
  validateGuard(guard as Guard);
}

function triggerMessage(phase: TriggerPhase) {
  if (phase === "approval") return "请选择有效的审批类型";
  if (phase === "before_action" || phase === "after_action")
    return "请选择有效的操作名称";
  return "请选择有效的触发事件";
}

export const ruleSchema = z
  .object({
    on: z.string().regex(/^[\w.:-]{1,100}$/),
    phase: z
      .enum(["event", "context", "before_action", "after_action"])
      .default("event"),
    parent: z
      .enum([
        "root",
        "safety",
        "context_assembly",
        "dispatch",
        "self_maintenance",
      ])
      .optional(),
    dedupeBy: z.array(z.string()).max(10).optional(),
    order: z.number().default(100),
    root: z.record(z.string(), z.any()),
  })
  .strict()
  .transform((spec) => {
    const phase: Phase = spec.phase;
    const parent = spec.parent ?? defaultParent[phase];
    ensure(
      parentsFor(phase).includes(parent),
      "请选择适合当前运行阶段的分支",
    );
    ensure(
      phase !== "context" || spec.on === "message",
      "准备对话阶段的触发事件固定为 message",
    );
    ensure(
      phase !== "event" || spec.on !== "message",
      "事件触发阶段请使用具体事件名（如 message.received）",
    );
    ensure(isTriggerForPhase(phase, spec.on), triggerMessage(phase));
    return { ...spec, phase, parent };
  });

const definitionFields = new Set(["type", "children", "label", "leafId"]);
const entryFields = new Set([
  "id",
  "enabled",
  "invariant",
  "locked",
  "lockedPosition",
  "mount",
  "customStart",
  "wrapper",
  "optional",
  "priority",
  "failOnError",
  "arbitrate",
  "phase",
  "rule",
  "builtin",
  "requires",
  "rulesWhen",
  "sharedRulesWhen",
]);
const builtinSkillFields = new Set(["agent", "model", "effort"]);

function allowedFields(node: Node, entry: boolean) {
  const allowed = new Set([
    ...nodeTypeFields(node.type),
    ...definitionFields,
  ]);
  if (entry) {
    for (const field of entryFields) allowed.add(field);
    if (
      node.type === "skill" &&
      typeof node.builtin === "string" &&
      isModelStage(node.builtin)
    )
      for (const field of builtinSkillFields) allowed.add(field);
  }
  return allowed;
}

function validateEntryFields(node: Node) {
  if (node.id !== undefined) ensure(typeof node.id === "string", "节点编号无效");
  if (node.enabled !== undefined)
    ensure(typeof node.enabled === "boolean", "请选择节点启用状态");
  if (node.invariant !== undefined)
    ensure(["hard", "soft"].includes(node.invariant), "节点约束无效");
  for (const key of [
    "locked",
    "lockedPosition",
    "wrapper",
    "optional",
    "failOnError",
    "arbitrate",
  ])
    if (node[key] !== undefined)
      ensure(typeof node[key] === "boolean", "节点标记无效");
  if (node.mount !== undefined)
    ensure(
      typeof node.mount === "string" && isBranchId(node.mount),
      "固定分组无效",
    );
  if (node.customStart !== undefined)
    ensure(
      Number.isInteger(node.customStart) && node.customStart >= 0,
      "固定分组位置无效",
    );
  if (node.priority !== undefined)
    ensure(
      typeof node.priority === "number" && Number.isFinite(node.priority),
      "节点优先级无效",
    );
  if (node.builtin !== undefined)
    ensure(
      node.type === "skill" &&
        typeof node.builtin === "string" &&
        isBuiltinSkillId(node.builtin),
      "内置技能无效",
    );
  if (node.phase !== undefined)
    ensure(
      typeof node.phase === "string" && isTriggerPhase(node.phase),
      "请选择有效的运行阶段",
    );
  if (node.requires !== undefined) validateGuard(node.requires);
  for (const guards of [node.rulesWhen, node.sharedRulesWhen])
    if (guards !== undefined) {
      ensure(
        guards && typeof guards === "object" && !Array.isArray(guards),
        "规则条件无效",
      );
      for (const [key, guard] of Object.entries(guards)) {
        ensure(isTriggerPhase(key), "规则条件阶段无效");
        validateGuard(guard as Guard);
      }
    }
}

export function validateTree(
  root: Node,
  phase: string = "event",
  options: { entry?: boolean } = {},
) {
  const entry = !!options.entry;
  const simulation = phase === "simulation";
  ensure(simulation || isTriggerPhase(phase), "请选择有效的运行阶段");
  let count = 0;
  const agents = new Set<string>();

  function walk(
    node: Node,
    inheritedPhase: TriggerPhase | "simulation",
    depth: number,
  ) {
    ensure(depth <= 12 && ++count <= 128, "规则超过深度或节点限制");
    ensure(node && typeof node === "object" && !Array.isArray(node), "节点无效");
    const rawType = node.type;
    ensure(typeof rawType === "string" && isNodeType(rawType), "不支持的节点类型");
    const type = rawType as NodeType;
    const allowed = allowedFields(node, entry);
    for (const key of Object.keys(node))
      ensure(allowed.has(key), `节点包含不支持的字段：${key}`);

    if (node.title !== undefined)
      ensure(typeof node.title === "string", "请用文字填写节点名称");
    if (node.description !== undefined)
      ensure(typeof node.description === "string", "请用文字填写节点说明");
    if (node.label !== undefined)
      ensure(typeof node.label === "string", "请用文字填写节点名称");
    if (node.leafId !== undefined)
      ensure(typeof node.leafId === "string", "节点标记无效");
    if (node.when !== undefined) validateGuard(node.when);
    if (node.guard !== undefined) validateGuard(node.guard);

    let nodePhase = inheritedPhase;
    if (entry) {
      validateEntryFields(node);
      if (node.phase !== undefined) nodePhase = node.phase as TriggerPhase;
    }
    if (nodePhase !== "simulation") {
      ensure(
        nodeAllowedInPhase(type, nodePhase),
        nodePhase === "approval"
          ? "请为审批阶段选择合适的节点类型"
          : "请为当前运行阶段选择合适的动作",
      );
      if (node.on !== undefined) {
        ensure(typeof node.on === "string", triggerMessage(nodePhase));
        ensure(isTriggerForPhase(nodePhase, node.on), triggerMessage(nodePhase));
      }
    } else if (node.on !== undefined) {
      ensure(typeof node.on === "string", "请选择有效的触发条件");
    }

    if (node.type === "condition") validateCondition(node);
    if (node.type === "parallel" && node.policy !== undefined)
      ensure(
        ["all", "any", "collect"].includes(node.policy),
        "请选择并行完成条件",
      );
    for (const [field, limit] of Object.entries(nodeFieldLimits(type))) {
      const raw = node[field] ?? nodeDefaults(type)[field];
      ensure(typeof raw === "number" && Number.isFinite(raw), limit.message);
      const value = raw as number;
      if (limit.integer) ensure(Number.isInteger(value), limit.message);
      ensure(
        limit.exclusiveMin ? value > limit.min : value >= limit.min,
        limit.message,
      );
      ensure(value <= limit.max, limit.message);
    }
    if (node.target !== undefined) {
      ensure(
        typeof node.target === "string" && isStopTargetId(node.target),
        "请选择有效的停止范围",
      );
      ensure(
        nodePhase === "simulation" || nodePhase !== "before_action",
        "请选择有效的停止范围",
      );
    }
    if (node.output !== undefined)
      ensure(
        ["skill", "agent"].includes(type) &&
          typeof node.output === "string" &&
          /^[a-zA-Z][\w]{0,63}$/.test(node.output),
        "请填写有效的结果名称",
      );
    if (node.agent !== undefined) {
      ensure(
        (type === "agent" ||
          (entry &&
            type === "skill" &&
            typeof node.builtin === "string" &&
            isModelStage(node.builtin))) &&
          typeof node.agent === "string" &&
          node.agent.trim(),
        "请为助手节点选择有效的助手",
      );
      agents.add(node.agent);
    }
    for (const field of ["model", "effort"])
      if (node[field] !== undefined)
        ensure(typeof node[field] === "string", "请选择有效的助手配置");
    if (node.reason !== undefined)
      ensure(
        type === "agent" && typeof node.reason === "string",
        "请用文本填写助手要求",
      );
    if (node.titleTemplate !== undefined)
      ensure(
        type === "remind" && typeof node.titleTemplate === "string",
        "请填写提醒标题",
      );
    if (type === "skill" && !node.builtin)
      ensure(
        typeof node.skillId === "string" && node.skillId.trim(),
        "请为技能节点选择技能",
      );
    if (type === "inject") {
      if (node.providers !== undefined)
        ensure(
          Array.isArray(node.providers) &&
            node.providers.length > 0 &&
            node.providers.length <= providerIds.length &&
            node.providers.every(
              (id: unknown) => typeof id === "string" && isProviderId(id),
            ),
          "请选择有效的资料来源",
        );
      if (node.memory !== undefined)
        ensure(
          Array.isArray(node.memory) &&
            node.memory.length > 0 &&
            node.memory.length <= 24 &&
            node.memory.every(
              (value: unknown) =>
                typeof value === "string" &&
                value.length >= 1 &&
                value.length <= 350,
            ),
          "请选择有效的记忆",
        );
      if (!node.providers?.length && !node.memory?.length)
        ensure(typeof node.template === "string", "缺少内容模板");
      else if (node.template !== undefined)
        ensure(typeof node.template === "string", "请填写内容模板");
    } else if (
      (type === "remind" || type === "message") &&
      typeof node.template !== "string"
    )
      ensure(false, "缺少内容模板");

    const childKind = nodeSpecs[type].childKind;
    if (childKind === "none") {
      ensure(node.children === undefined, "操作和条件节点不能包含子节点");
    } else if (childKind === "one") {
      ensure(
        Array.isArray(node.children) && node.children.length === 1,
        "装饰节点只能有一个子节点",
      );
    } else {
      ensure(
        Array.isArray(node.children) && node.children.length > 0,
        "组合节点需要子节点",
      );
    }
    if (Array.isArray(node.children))
      for (const child of node.children) walk(child, nodePhase, depth + 1);
  }
  walk(root, simulation ? "simulation" : (phase as TriggerPhase), 1);
  return agents;
}

export function matches(guard: Guard, facts: Facts): boolean | undefined {
  if ("path" in guard) return condition(guard, facts);
  if ("not" in guard) {
    const value = matches(guard.not, facts);
    return value === undefined ? undefined : !value;
  }
  const all = "all" in guard;
  let missing = false;
  for (const child of all ? guard.all : guard.any) {
    const value = matches(child, facts);
    if (value === !all) return !all;
    if (value === undefined) missing = true;
  }
  return missing ? undefined : all;
}
export function condition(
  node: Node | { path?: string; op?: string; value?: unknown; ref?: string },
  facts: Facts,
) {
  const value = read(facts, node.path!);
  if (value === undefined && node.op !== "exists") return undefined;
  const right = node.ref ? read(facts, node.ref) : node.value;
  if (node.ref && right === undefined) return undefined;
  return operators[node.op as Comparison](value, right);
}
export { tick } from "./machine.ts";
