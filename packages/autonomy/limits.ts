import { z } from "zod";
import { delegationSettings } from "../contracts/policies.ts";
import type { limitTaskStatuses } from "../contracts/tasks.ts";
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

type LimitTaskStatus = (typeof limitTaskStatuses)[number];

export class TaskLimit extends Problem {
  status: LimitTaskStatus;
  constructor(status: LimitTaskStatus, message: string) {
    super(message, 429);
    this.status = status;
  }
}

export function canDelegate(s: Store, depth = 0) {
  return depth < Number(s.prefs().delegationDepth || delegationSettings.depth);
}

export function newTurn(task: Item) {
  return { deadline: null, callsAtStart: task.spent?.calls ?? 0 } as const;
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
  if (left.seconds <= 0)
    throw new TaskLimit("wall_time_exhausted", "Task time limit reached");
  if (left.cost <= 0)
    throw new TaskLimit("cost_exhausted", "Task cost limit reached");
  if (left.calls < calls)
    throw new TaskLimit(
      "budget_exhausted",
      `Model call limit reached for this turn (${task.budget.calls})`,
    );
  return left;
}

export function limits(budget: unknown) {
  const input = delegationBudget.parse(budget ?? {});
  const requested = typeof input === "number" ? { calls: input } : input;
  const result: Record<string, number> = {};
  for (const key of ["calls", "cost", "seconds"] as const) {
    const value = requested[key] ?? Infinity;
    if (Number.isFinite(value)) result[key] = value;
  }
  return { budget: result, spent: { calls: 0, cost: 0 } };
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

function* walkLineage(
  s: Store,
  id: string | undefined,
  seen: Set<string>,
): Generator<Item> {
  if (!id || seen.has(id)) return;
  seen.add(id);
  const row = s.get(id);
  if (!row) return;
  yield row;
  if (row.taskId) yield* walkLineage(s, String(row.taskId), seen);
  if (row.parentRunId) yield* walkLineage(s, String(row.parentRunId), seen);
}

export function lineage(s: Store, id: string | undefined) {
  return walkLineage(s, id, new Set());
}

function charged(row: Item) {
  return row.kind === "task" || !!(row.budget || row.spent);
}

export function availableBudget(s: Store, ids: (string | undefined)[]) {
  const result = { calls: Infinity, cost: Infinity, seconds: Infinity };
  for (const id of new Set(ids.filter(Boolean) as string[]))
    for (const row of lineage(s, id)) {
      const left = check(row, 1);
      result.calls = Math.min(result.calls, left.calls);
      result.cost = Math.min(result.cost, left.cost);
      result.seconds = Math.min(result.seconds, left.seconds);
    }
  const budget: Record<string, number> = {};
  for (const key of ["calls", "cost", "seconds"] as const)
    if (Number.isFinite(result[key])) budget[key] = result[key];
  return { budget, spent: { calls: 0, cost: 0 }, callsAtStart: 0 };
}

export function charge(s: Store, id: string, calls: number, cost: number) {
  return s.tx(() => {
    let available = Infinity;
    for (const row of lineage(s, id)) {
      if (calls) available = Math.min(available, check(row, calls).calls);
      if (!charged(row)) continue;
      const spent = row.spent ?? { calls: 0, cost: 0 };
      s.patch(row.id, {
        spent: {
          calls: (spent.calls ?? 0) + calls,
          cost: (spent.cost ?? 0) + cost,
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

export interface BudgetTimer {
  clear(): void;
  pause(): void;
  resume(): void;
}

const noopBudgetTimer: BudgetTimer = {
  clear() {},
  pause() {},
  resume() {},
};

export function beginBudget(
  s: Store,
  task: Item,
  ctrl: AbortController,
): BudgetTimer {
  const parentRun = task.parentRunId
    ? s.get(String(task.parentRunId))
    : undefined;
  let deadline = Math.min(
    task.deadline ?? Date.now() + (task.budget?.seconds ?? Infinity) * 1000,
    parentRun?.deadline ?? Infinity,
  );
  if (!Number.isFinite(deadline)) return noopBudgetTimer;
  if (deadline <= Date.now())
    throw new TaskLimit("wall_time_exhausted", "Task time limit reached");
  s.patch(task.id, { deadline });

  let timer: ReturnType<typeof setTimeout> | undefined;
  let pauseCount = 0;
  let remainingMs = Math.max(0, deadline - Date.now());
  let cleared = false;

  const fire = () => {
    timer = undefined;
    ctrl.abort(
      new TaskLimit("wall_time_exhausted", "Task time limit reached"),
    );
  };

  const arm = (ms: number) => {
    if (cleared || ctrl.signal.aborted) return;
    if (ms <= 0) {
      fire();
      return;
    }
    timer = setTimeout(fire, ms);
  };

  const clear = () => {
    if (cleared) return;
    cleared = true;
    if (timer) {
      clearTimeout(timer);
      timer = undefined;
    }
    ctrl.signal.removeEventListener("abort", clear);
  };

  const pause = () => {
    if (cleared || ctrl.signal.aborted) return;
    pauseCount++;
    if (pauseCount > 1) return;
    if (timer) {
      clearTimeout(timer);
      timer = undefined;
    }
    remainingMs = Math.max(0, deadline - Date.now());
  };

  const resume = () => {
    if (cleared || ctrl.signal.aborted || pauseCount === 0) return;
    pauseCount--;
    if (pauseCount > 0) return;
    deadline = Date.now() + remainingMs;
    const current = s.get(task.id);
    if (current && ["queued", "running"].includes(String(current.status)))
      s.patchQuiet(task.id, { deadline });
    arm(remainingMs);
  };

  ctrl.signal.addEventListener("abort", clear, { once: true });
  arm(remainingMs);
  return { clear, pause, resume };
}
