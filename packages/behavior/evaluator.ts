import {
  actionsFor,
  branches,
  modifiers,
  branchNames,
  phaseNames,
  defaultParent,
  parentsFor,
  type Phase,
  type Parent,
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
const operators: Record<string, (left: any, right: any) => boolean> = {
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
    phase: z.enum(Object.keys(phaseNames) as Phase[]).default("event"),
    parent: z.enum(Object.keys(branchNames) as Parent[]).optional(),
    scope: z
      .object({
        workspaceId: z.string().min(1).optional(),
        conversationId: z.string().min(1).optional(),
      })
      .strict()
      .default({}),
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
    return { ...spec, parent };
  });
export function validateTree(root: Node, phase = "event") {
  let count = 0;
  function walk(node: Node, depth: number) {
    ensure(depth <= 12 && ++count <= 128, "规则超过深度或节点限制");
    ensure(node && typeof node.type === "string", "节点缺少类型");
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
          Object.hasOwn(operators, node.op),
        "条件路径或操作符无效",
      );
      ensure(node.op !== "in" || Array.isArray(node.value), "请填写备选值列表");
    } else {
      ensure(leaf.includes(node.type), "不支持的叶节点");
      ensure(
        phase === "simulation" ||
          actionsFor[phase as Phase]?.includes(node.type),
        "请为当前运行阶段选择合适的动作",
      );
      if (node.type === "skill")
        ensure(
          node.skillId && Number.isSafeInteger(node.version),
          "技能节点必须锁定版本",
        );
      if (node.type === "inject" && node.memory)
        z.array(z.string().min(1).max(350)).min(1).max(24).parse(node.memory);
      else if (["inject", "remind"].includes(node.type))
        ensure(typeof node.template === "string", "缺少内容模板");
    }
  }
  walk(root, 1);
  if (phase === "event" || phase === "after_action") {
    const wakes = (node: Node): number => {
      const counts = (node.children || []).map(wakes);
      return node.type === "wake"
        ? 1
        : node.type === "selector"
          ? Math.max(0, ...counts)
          : counts.reduce((a, b) => a + b, 0);
    };
    ensure(wakes(root) <= 1, "每次事件可交给助手一次");
  }
}
export function tick(
  root: Node,
  facts: Facts,
  cooldowns: Record<string, number> = {},
  now = Date.now(),
) {
  validateTree(root, "simulation");
  type Status = "success" | "failure" | "unknown";
  const plan: Node[] = [];
  const trace: { path: string; type: string; status: Status }[] = [];
  const touched: Record<string, number> = {};
  function visit(node: Node, path: string): Status {
    ensure(trace.length < 1024, "规则求值超出步数限制");
    const start = plan.length;
    const prior = { ...touched };
    const finish = (status: Status) => {
      if (status !== "success") {
        plan.splice(start);
        for (const key of Object.keys(touched))
          if (!Object.hasOwn(prior, key)) delete touched[key];
      }
      trace.push({ path, type: node.type, status });
      return status;
    };
    if (node.type === "condition") {
      const value = read(facts, node.path);
      return finish(
        value === undefined && node.op !== "exists"
          ? "unknown"
          : operators[node.op](value, node.value)
            ? "success"
            : "failure",
      );
    }
    if (leaf.includes(node.type)) {
      const text = String(node.template || node.reason || "")
        .replace(/{{([\w.]+)}}/g, (_, key) => String(read(facts, key) ?? ""))
        .slice(0, 4000);
      plan.push({ ...node, text });
      return finish("success");
    }
    const children = node.children!;
    if (node.type === "cooldown" && (cooldowns[path] || 0) > now)
      return finish("failure");
    let unknown = false;
    let passed = 0;
    for (const [idx, child] of children.entries()) {
      const status = visit(child, `${path}.${idx}`);
      if (node.type === "selector" && status === "success") {
        if (
          unknown &&
          plan
            .slice(start)
            .some((step) => !["remind", "nothing", "stop"].includes(step.type))
        )
          return finish("unknown");
        return finish("success");
      }
      if (node.type === "sequence" && status !== "success")
        return finish(status);
      if (node.type === "inverter")
        return finish(
          status === "unknown"
            ? status
            : status === "success"
              ? "failure"
              : "success",
        );
      if (node.type === "force_success")
        return finish(status === "unknown" ? status : "success");
      if (node.type === "cooldown" && status === "success")
        touched[path] = now + Math.max(1, Number(node.seconds) || 60) * 1000;
      if (node.type === "retry" && status === "success")
        for (const step of plan.slice(start))
          step.retries = Math.min(3, Math.max(0, Number(node.count) || 1));
      if (status === "unknown") unknown = true;
      if (status === "success") passed++;
    }
    const ok =
      node.type === "parallel" && node.policy !== "all"
        ? passed > 0
        : passed === children.length;
    return finish(ok ? "success" : unknown ? "unknown" : "failure");
  }
  const status = visit(root, "root");
  return { status, plan, trace, touched };
}
