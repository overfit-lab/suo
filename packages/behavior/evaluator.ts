import {
  guardSchema,
  isComparisonId,
  providerIds,
  type Comparison,
  type Guard,
} from "../contracts/tree.ts";
import {
  actionsFor,
  branches,
  modifiers,
  branchIds,
  phaseIds,
  defaultParent,
  isStopTargetId,
  parentsFor,
  type Phase,
} from "../contracts/behavior.ts";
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
const leaf = Object.values(actionsFor).flat();
const combos = [...branches, ...modifiers];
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
export const ruleSchema = z
  .object({
    on: z.string().regex(/^[\w.:-]{1,100}$/),
    phase: z.enum(phaseIds).default("event"),
    parent: z.enum(branchIds).optional(),
    dedupeBy: z.array(z.string()).max(10).optional(),
    order: z.number().default(100),
    root: z.record(z.string(), z.any()),
  })
  .strict()
  .transform((spec) => {
    const parent = spec.parent ?? defaultParent[spec.phase];
    ensure(
      parentsFor(spec.phase).includes(parent),
      "请选择适合当前运行阶段的分支",
    );
    ensure(
      spec.phase !== "context" || spec.on === "message",
      "准备对话阶段的触发事件固定为 message",
    );
    ensure(
      spec.phase !== "event" || spec.on !== "message",
      "事件触发阶段请使用具体事件名（如 message.received）",
    );
    return { ...spec, parent };
  });
export function validateTree(root: Node, phase = "event") {
  let count = 0;
  const agents = new Set<string>();
  function walk(node: Node, depth: number) {
    ensure(depth <= 12 && ++count <= 128, "规则超过深度或节点限制");
    ensure(node && typeof node.type === "string", "节点缺少类型");
    ensure(
      ![
        "id",
        "phase",
        "on",
        "rule",
        "optional",
        "arbitrate",
        "priority",
        "enabled",
        "builtin",
        "operation",
        "locked",
        "mount",
        "lockedPosition",
        "requires",
        "failOnError",
        "wrapper",
        "rulesWhen",
        "sharedRulesWhen",
      ].some((key) => Object.hasOwn(node, key)),
      "请使用可编辑的规则节点字段",
    );
    if (node.when) guardSchema.parse(node.when);
    ensure(!node.providers || node.type === "inject", "资料来源只能用于补充资料节点");
    ensure(
      node.label === undefined || typeof node.label === "string",
      "请用文字填写节点名称",
    );
    ensure(
      node.agent === undefined ||
        (node.type === "agent" &&
          typeof node.agent === "string" &&
          node.agent.trim()),
      "请为助手节点选择有效的助手",
    );
    if (node.agent) agents.add(node.agent);
    if (node.type === "stop" && node.target !== undefined)
      ensure(
        phase !== "before_action" &&
          typeof node.target === "string" &&
          isStopTargetId(node.target),
        "请选择有效的停止范围",
      );
    if (node.type === "parallel")
      ensure(
        [undefined, "all", "any", "collect"].includes(node.policy),
        "请选择并行完成条件",
      );
    if (node.type === "retry")
      ensure(
        Number.isInteger(node.count ?? 1) &&
          (node.count ?? 1) >= 0 &&
          (node.count ?? 1) <= 3,
        "重试次数应为 0 至 3 次",
      );
    if (node.type === "timeout" || node.type === "cooldown")
      ensure(
        Number.isFinite(node.seconds ?? 60) &&
          (node.seconds ?? 60) > 0 &&
          (node.seconds ?? 60) <= 2147483,
        "请填写有效时长",
      );
    if (node.output !== undefined)
      ensure(
        ["skill", "agent"].includes(node.type) &&
          typeof node.output === "string" &&
          /^[a-zA-Z][\w]{0,63}$/.test(node.output),
        "请填写有效的结果名称",
      );
    if (node.type === "agent")
      ensure(
        node.reason === undefined || typeof node.reason === "string",
        "请用文本填写助手要求",
      );
    ensure(
      combos.includes(node.type) || node.children === undefined,
      "操作和条件节点不能包含子节点",
    );
    if (combos.includes(node.type)) {
      ensure(
        Array.isArray(node.children) && node.children.length > 0,
        "组合节点需要子节点",
      );
      if (modifiers.includes(node.type))
        ensure(node.children.length === 1, "装饰节点只能有一个子节点");
      for (const child of node.children) walk(child, depth + 1);
    } else if (node.type === "condition") {
      ensure(
        typeof node.path === "string" &&
          node.path.trim() &&
          isComparisonId(node.op),
        "条件路径或操作符无效",
      );
      ensure(
        node.ref === undefined ||
          (typeof node.ref === "string" && node.ref.trim()),
        "请填写比较字段",
      );
      ensure(
        node.op !== "in" || node.ref || Array.isArray(node.value),
        "请填写备选值列表",
      );
    } else {
      ensure(leaf.includes(node.type), "不支持的叶节点");
      ensure(
        phase === "simulation" ||
          actionsFor[phase as Phase]?.includes(node.type),
        "请为当前运行阶段选择合适的动作",
      );
      if (node.type === "skill")
        ensure(
          typeof node.skillId === "string" && node.skillId.trim(),
          "请为技能节点选择技能",
        );
      if (node.type === "inject" && node.providers)
        z.array(z.enum(providerIds))
          .min(1)
          .max(providerIds.length)
          .parse(node.providers);
      if (node.titleTemplate !== undefined)
        ensure(
          node.type === "remind" && typeof node.titleTemplate === "string",
          "请填写提醒标题",
        );
      if (node.type === "inject" && node.memory)
        z.array(z.string().min(1).max(350)).min(1).max(24).parse(node.memory);
      else if (
        node.type === "remind" ||
        node.type === "message" ||
        (node.type === "inject" && !node.providers)
      )
        ensure(typeof node.template === "string", "缺少内容模板");
    }
  }
  walk(root, 1);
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
