import type { Item } from "../contracts/index.ts";
import type { Life } from "../core/life.ts";
import { executionChat } from "../context/projectScope.ts";
import { ensure, type Store } from "../storage/index.ts";

export function childReport(s: Store, task: Item) {
  const attempt = task.runId && s.get(task.runId);
  const end = task.status === "running" ? Date.now() : attempt?.updated;
  return {
    id: task.id,
    title: task.title,
    status: task.status,
    closed: task.closed || task.status === "cancelled",
    result: task.result,
    question: task.question,
    error: task.error,
    progress: task.progress,
    model_calls: task.spent.calls,
    cost_usd: task.spent.cost,
    seconds: end && attempt ? (end - attempt.created) / 1000 : 0,
    files: task.artifacts ?? [],
  };
}

const active = (task: Item) => ["queued", "running"].includes(task.status);
type Steer = (text: string, consumed: () => void) => void;

export class ChildTurns {
  private work: Life;
  private chat: string;
  private parent?: Item;
  private project?: string;
  private pending = new Set<string>();
  private tracked = false;
  get started() {
    return this.tracked;
  }
  private waiting = new Map<string, Set<() => void>>();
  private subscribed = false;
  private sent = new Map<string, number>();
  private steer?: Steer;
  constructor(work: Life, chat: string, parent?: Item) {
    this.work = work;
    this.chat = chat;
    this.parent = parent;
    this.project = executionChat(work.s, chat).projectId;
  }
  owns(task: Item) {
    return (
      task.delegated &&
      task.chat === this.chat &&
      task.parentTask === this.parent?.id &&
      (!!this.parent || task.projectId === this.project)
    );
  }
  get(id: string) {
    const task = this.work.s.need(id, "task");
    ensure(this.owns(task), "Select a subtask delegated by this assistant", 403);
    return task;
  }
  hasOwned() {
    return this.work.s.all("task", this.chat).some((task) => this.owns(task));
  }
  track(task: Item) {
    this.tracked = true;
    this.pending.add(task.id);
    this.subscribe();
    this.work.scheduleDrain();
  }
  private subscribe() {
    const needed =
      this.waiting.size > 0 || (!!this.steer && this.pending.size > 0);
    if (needed === this.subscribed) return;
    this.subscribed = needed;
    const { events } = this.work.s;
    if (needed) events.on("event", this.notify);
    else events.off("event", this.notify);
  }
  private notify = (event: { ref: string; type: string }) => {
    if (event.type !== "task.updated") return;
    const id = event.ref;
    const listeners = this.waiting.get(id);
    if (!listeners && !this.pending.has(id)) return;
    const row = this.work.s.get(id);
    if (!row || active(row)) return;
    if (listeners) {
      for (const done of [...listeners]) done();
      return;
    }
    if (!this.steer || this.sent.get(id) === row.attempt) return;
    this.sent.set(id, row.attempt);
    this.steer?.(reportText([childReport(this.work.s, row)]), () => {
      const current = this.work.s.get(id);
      if (current && current.attempt === row.attempt && !active(current))
        this.received(current);
    });
  };
  received(task: Item) {
    this.pending.delete(task.id);
    this.subscribe();
    if (!this.parent && task.reportedAttempt !== task.attempt)
      this.work.s.patch(task.id, { reportedAttempt: task.attempt });
  }
  listen(steer?: Steer) {
    this.steer = steer;
    this.subscribe();
  }
  get outstanding() {
    return [...this.pending];
  }
  async followUp(signal: AbortSignal) {
    const states = await this.wait(signal, this.outstanding);
    return `${reportText(Object.values(states))}\nContinue the assigned task using these reports. Resolve outstanding issues and report the result.`;
  }
  async wait(signal: AbortSignal, ids?: string[], timeout?: number) {
    const { work } = this;
    const { s } = work;
    const selected = ids?.length
      ? [...new Set(ids)]
      : s
          .all("task", this.chat)
          .filter((task) => this.owns(task))
          .map((task) => task.id);
    ensure(selected.length, "This assistant has no delegated subtasks yet");
    const tasks = () => selected.map((id) => this.get(id));
    signal.throwIfAborted();
    const remaining = tasks().filter(active);
    if (remaining.length && timeout !== 0) {
      const parent = timeout === undefined ? this.parent : undefined;
      if (parent) work.taskSlots.suspend(parent.id);
      work.scheduleDrain();
      try {
        await new Promise<void>((resolve) => {
          const callbacks = new Map<string, () => void>();
          const remove = (id: string) => {
            const listeners = this.waiting.get(id)!;
            listeners.delete(callbacks.get(id)!);
            if (!listeners.size) this.waiting.delete(id);
            callbacks.delete(id);
          };
          const finish = () => {
            clearTimeout(timer);
            signal.removeEventListener("abort", finish);
            for (const id of callbacks.keys()) remove(id);
            this.subscribe();
            resolve();
          };
          const timer =
            timeout === undefined
              ? undefined
              : setTimeout(finish, timeout * 1000);
          signal.addEventListener("abort", finish, { once: true });
          for (const { id } of remaining) {
            const done = () => {
              remove(id);
              if (!callbacks.size) finish();
            };
            callbacks.set(id, done);
            const listeners = this.waiting.get(id) ?? new Set();
            listeners.add(done);
            this.waiting.set(id, listeners);
          }
          this.subscribe();
        });
      } finally {
        if (parent)
          await work.taskSlots.resume(parent.id, signal, () =>
            work.scheduleDrain(),
          );
      }
    }
    signal.throwIfAborted();
    return Object.fromEntries(
      tasks().map((task) => {
        if (!active(task)) this.received(task);
        return [task.id, childReport(s, task)];
      }),
    );
  }
}

function reportText(reports: ReturnType<typeof childReport>[]) {
  return `Child task reports (reference only)\n${JSON.stringify(reports)}`;
}
