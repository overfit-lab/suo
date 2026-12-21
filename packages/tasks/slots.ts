import type { Item } from "../contracts/index.ts";
import type { workspaceLimits } from "../contracts/policies.ts";
import type { Store } from "../storage/index.ts";

type Pool = keyof typeof workspaceLimits;
function poolFor(s: Store, task: Item): Pool | undefined {
  if (task.access.workspace !== "none") return "projectWorkers";
  const kind = task.projectId && s.get(task.projectId)?.projectKind;
  if (kind === "browser" || kind === "desktop") return "computerWorkers";
}

export class TaskSlots {
  private suspended = new Map<
    string,
    { count: number; wake: Set<() => void> }
  >();

  suspend(id: string) {
    const entry = this.suspended.get(id) ?? { count: 0, wake: new Set() };
    entry.count++;
    this.suspended.set(id, entry);
  }

  async resume(id: string, signal: AbortSignal, schedule: () => void) {
    const entry = this.suspended.get(id);
    if (!entry) return;
    entry.count--;
    if (signal.aborted) {
      this.release(id);
      return;
    }
    await new Promise<void>((resolve) => {
      const stop = () => this.release(id);
      entry.wake.add(() => {
        signal.removeEventListener("abort", stop);
        resolve();
      });
      signal.addEventListener("abort", stop, { once: true });
      schedule();
    });
  }

  private release(id: string) {
    const entry = this.suspended.get(id);
    this.suspended.delete(id);
    for (const wake of entry?.wake ?? []) wake();
  }

  admission(s: Store) {
    const prefs = s.prefs();
    const running = s.byStatus("task", "running");
    const used: Record<Pool, number> = {
      projectWorkers: 0,
      computerWorkers: 0,
    };
    const acquire = (task: Item) => {
      const pool = poolFor(s, task);
      if (!pool) return true;
      const limit = Number(prefs[pool]);
      if (limit && used[pool] >= limit) return false;
      used[pool]++;
      return true;
    };
    for (const task of running) {
      if (this.suspended.has(task.id)) continue;
      const pool = poolFor(s, task);
      if (pool) used[pool]++;
    }
    for (const task of running) {
      const entry = this.suspended.get(task.id);
      if (!entry?.wake.size) continue;
      const pool = poolFor(s, task);
      if (!pool || !Number(prefs[pool]) || (entry.count === 0 && acquire(task)))
        this.release(task.id);
    }
    return acquire;
  }
}
