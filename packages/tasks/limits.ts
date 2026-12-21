import { z } from "zod";
import { delegationSettings } from "../contracts/policies.ts";
import type { Item } from "../contracts/index.ts";
import { ensure, Problem, type Store } from "../storage/index.ts";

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
export class TaskLimit extends Problem {
  status: "budget_exhausted" | "cost_exhausted" | "wall_time_exhausted";
  constructor(status: TaskLimit["status"], message: string) {
    super(message, 429);
    this.status = status;
  }
}

export function canDelegate(s: Store, parent?: Item) {
  return (
    (parent?.depth ?? 0) <
    Number(s.prefs().delegationDepth || delegationSettings.depth)
  );
}

export function newTurn(task: Item) {
  return { deadline: null, callsAtStart: task.spent?.calls ?? 0 };
}

function remaining(task: Item, now = Date.now()) {
  return {
    calls:
      (task.budget?.calls ?? Infinity) -
      ((task.spent?.calls ?? 0) - (task.callsAtStart ?? 0)),
    cost: (task.budget?.cost ?? Infinity) - (task.spent?.cost ?? 0),
    seconds: task.deadline
      ? (task.deadline - now) / 1000
      : (task.budget?.seconds ?? Infinity),
  };
}

function check(task: Item, calls: number) {
  ensure(task.status !== "cancelled", "Task was cancelled", 409);
  const left = remaining(task);
  if (left.seconds <= 0) throw timeLimit();
  if (left.cost <= 0)
    throw new TaskLimit("cost_exhausted", "Task cost limit reached");
  if (left.calls < calls)
    throw new TaskLimit(
      "budget_exhausted",
      `Model call limit reached for this turn (${task.budget.calls})`,
    );
  return left;
}

const timeLimit = () => new TaskLimit("wall_time_exhausted", "Task time limit reached");

export function limits(budget: unknown, parent?: Item) {
  const input = delegationBudget.parse(budget ?? {});
  const requested = typeof input === "number" ? { calls: input } : input;
  const available = parent && check(parent, 1);
  const result: Record<string, number> = {};
  for (const key of ["calls", "cost", "seconds"] as const) {
    const value = Math.min(
      requested[key] ?? Infinity,
      available?.[key] ?? Infinity,
    );
    if (Number.isFinite(value)) result[key] = value;
  }
  return {
    budget: result,
    spent: { calls: 0, cost: 0 },
    parentTask: parent?.id,
  };
}
export function selectModel(backend: string, model?: string) {
  if (!model || !backend.startsWith("pi/")) return backend;
  if (model.startsWith("pi/")) return model;
  const [, provider] = backend.split("/");
  ensure(
    provider && !model.includes("/"),
    "Enter a model name from the current provider or a full model identifier",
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
  return s.tx(() => {
    let available = Infinity;
    for (const row of lineage(s, id)) {
      if (calls) available = Math.min(available, check(row, calls).calls);
      s.patch(row.id, {
        spent: {
          calls: (row.spent?.calls ?? 0) + calls,
          cost: (row.spent?.cost ?? 0) + cost,
        },
      });
    }
    return available;
  });
}

export function checkContinuation(s: Store, task: Item) {
  for (const row of lineage(s, task.id)) {
    if (row.id === task.id) check({ ...row, ...newTurn(row) }, 0);
    else check(row, 1);
  }
}

export function beginBudget(s: Store, task: Item, ctrl: AbortController) {
  const parent = task.parentTask ? s.need(task.parentTask, "task") : undefined;
  const deadline = Math.min(
    task.deadline ?? Date.now() + (task.budget?.seconds ?? Infinity) * 1000,
    parent?.deadline ?? Infinity,
  );
  ensure(!parent || parent.status !== "cancelled", "Parent task was cancelled", 409);
  if (!Number.isFinite(deadline)) return;
  if (deadline <= Date.now()) throw timeLimit();
  s.patch(task.id, { deadline });
  const timer = setTimeout(
    () => ctrl.abort(timeLimit()),
    deadline - Date.now(),
  );
  ctrl.signal.addEventListener("abort", () => clearTimeout(timer), {
    once: true,
  });
}
