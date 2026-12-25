import type { Item } from "../contracts/index.ts";
import type { workspaceLimits } from "../contracts/policies.ts";
import type { Store } from "../storage/index.ts";

type Pool = keyof typeof workspaceLimits;
function poolFor(task: Item): Pool | undefined {
  if (task.capability?.workspace && task.capability.workspace !== "none")
    return "projectWorkers";
}

interface SuspendedEntry {
  tokens: Set<symbol>;
  wake: Set<() => void>;
}

export class TaskSlots {
  private suspended = new Map<string, SuspendedEntry>();

  suspend(id: string): symbol {
    const token = Symbol("slot");
    const entry = this.suspended.get(id) ?? {
      tokens: new Set(),
      wake: new Set(),
    };
    entry.tokens.add(token);
    this.suspended.set(id, entry);
    return token;
  }

  unsuspend(id: string, token: symbol) {
    const entry = this.suspended.get(id);
    if (!entry) return;
    entry.tokens.delete(token);
    this.cleanupIfEmpty(id, entry);
  }

  async resume(
    id: string,
    token: symbol,
    signal: AbortSignal,
    schedule: () => void,
  ) {
    const entry = this.suspended.get(id);
    if (!entry) return;
    entry.tokens.delete(token);
    if (signal.aborted) {
      this.cleanupIfEmpty(id, entry);
      return;
    }
    await new Promise<void>((resolve) => {
      const wake = () => {
        entry.wake.delete(wake);
        signal.removeEventListener("abort", onAbort);
        this.cleanupIfEmpty(id, entry);
        resolve();
      };
      const onAbort = () => wake();
      entry.wake.add(wake);
      signal.addEventListener("abort", onAbort, { once: true });
      schedule();
    });
  }

  private cleanupIfEmpty(id: string, entry: SuspendedEntry) {
    if (
      this.suspended.get(id) === entry &&
      entry.tokens.size === 0 &&
      entry.wake.size === 0
    ) {
      this.suspended.delete(id);
    }
  }

  private wakeAll(id: string) {
    const entry = this.suspended.get(id);
    if (!entry) return;
    this.suspended.delete(id);
    for (const wake of [...entry.wake]) wake();
  }

  admission(s: Store) {
    const prefs = s.prefs();
    const running = [
      ...s.byStatus("task", "running"),
      ...s
        .byStatus("run", "running")
        .filter((run) => run.role === "subagent"),
    ];
    const used: Record<Pool, number> = {
      projectWorkers: 0,
    };
    const acquire = (workItem: Item) => {
      const pool = poolFor(workItem);
      if (!pool) return true;
      const limit = Number(prefs[pool]);
      if (limit && used[pool] >= limit) return false;
      used[pool]++;
      return true;
    };
    for (const item of running) {
      if (this.suspended.has(item.id)) continue;
      const pool = poolFor(item);
      if (pool) used[pool]++;
    }
    for (const item of running) {
      const entry = this.suspended.get(item.id);
      if (!entry?.wake.size || entry.tokens.size > 0) continue;
      const pool = poolFor(item);
      if (!pool || !Number(prefs[pool]) || acquire(item))
        this.wakeAll(item.id);
    }
    return acquire;
  }
}
