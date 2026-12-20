import { z } from "zod";
import type { Item } from "../contracts/index.ts";
import { ensure, type Store } from "../storage/index.ts";

const calls = z.number().int().positive();
export const delegationBudget = z.union([
  calls,
  z
    .object({
      calls: calls.optional(),
      cost: z.number().positive().optional(),
      seconds: z.number().positive().max(2147483).optional(),
    })
    .strict(),
]);
export function limits(budget: unknown, parent?: Item) {
  const input = delegationBudget.parse(budget ?? {});
  const requested = typeof input === "number" ? { calls: input } : input;
  const result: Record<string, number> = {};
  for (const key of ["calls", "cost", "seconds"] as const) {
    const remaining =
      key === "seconds"
        ? ((parent?.deadline ?? Infinity) - Date.now()) / 1000
        : (parent?.budget?.[key] ?? Infinity) - (parent?.spent?.[key] ?? 0);
    const value = Math.min(requested[key] ?? Infinity, remaining);
    ensure(value > 0, "父任务的预算已用完", 429);
    if (Number.isFinite(value)) result[key] = value;
  }
  return {
    budget: result,
    spent: { calls: 0, cost: 0 },
    parentTask: parent?.id,
    depth: (parent?.depth ?? -1) + 1,
  };
}
export function selectModel(backend: string, model?: string) {
  if (!model || !backend.startsWith("pi/")) return backend;
  if (model.startsWith("pi/")) return model;
  const [, provider] = backend.split("/");
  ensure(
    provider && !model.includes("/"),
    "请填写当前模型服务中的模型名称，或完整模型编号",
  );
  return `pi/${provider}/${model}`;
}
function* lineage(s: Store, id: string) {
  let task: Item | undefined = s.need(id, "task");
  while (task) {
    yield task;
    task = task.parentTask ? s.need(task.parentTask, "task") : undefined;
  }
}
export function charge(s: Store, id: string, calls: number, cost: number) {
  s.tx(() => {
    for (const row of lineage(s, id)) {
      const spent = {
        calls: (row.spent?.calls ?? 0) + calls,
        cost: (row.spent?.cost ?? 0) + cost,
      };
      if (calls) {
        ensure(
          row.status !== "cancelled" && (row.deadline ?? Infinity) > Date.now(),
          "任务已结束或超过时限",
          429,
        );
        ensure(
          spent.calls <= (row.budget?.calls ?? Infinity) &&
            spent.cost < (row.budget?.cost ?? Infinity),
          "委派预算已用完",
          429,
        );
      }
      s.patch(row.id, { spent });
    }
  });
}
export function beginBudget(s: Store, task: Item, ctrl: AbortController) {
  const parent = task.parentTask ? s.need(task.parentTask, "task") : undefined;
  const deadline = Math.min(
    task.deadline ?? Date.now() + (task.budget?.seconds ?? Infinity) * 1000,
    parent?.deadline ?? Infinity,
  );
  ensure(!parent || parent.status !== "cancelled", "父任务已取消", 409);
  if (!Number.isFinite(deadline)) return;
  ensure(deadline > Date.now(), "任务已超过时限", 429);
  s.patch(task.id, { deadline });
  const timer = setTimeout(
    () => ctrl.abort(new Error("任务已超过时限")),
    deadline - Date.now(),
  );
  ctrl.signal.addEventListener("abort", () => clearTimeout(timer), {
    once: true,
  });
}
