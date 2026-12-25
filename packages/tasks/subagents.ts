import { subagentCapability, type Capability } from "../contracts/capability.ts";
import type { RunContext } from "../contracts/run.ts";
import type { Item } from "../contracts/index.ts";
import { resolveTaskModel, type ModelCarrier } from "../context/modelSettings.ts";
import {
  availableBudget,
  canDelegate,
  selectModel,
  TaskLimit,
} from "../autonomy/limits.ts";
import { ensure, Problem, uid } from "../storage/index.ts";
import type { TaskHost } from "./types.ts";
import type { WorkspaceRef } from "../contracts/workspace.ts";
import { finalizeOwnerWorkspaces } from "./runs.ts";

export interface SubagentRequest {
  task: string;
  workspace?: "shared" | "isolated";
  model?: string;
  effort?: string;
  backend?: string;
  review?: boolean;
}

export interface SubagentOptions {
  depth: number;
  task?: Item;
  modelCarrier?: ModelCarrier;
}

export interface FollowUpEntry {
  id: string;
  text: string;
  created: number;
  consumed: boolean;
}

const activeStatuses = ["queued", "running"];

function active(run: Item) {
  return activeStatuses.includes(run.status);
}

type Steer = (text: string, consumed: () => void) => void;

export function subagentReport(s: TaskHost, run: Item) {
  const usage = s.s.get("usage_" + run.id);
  const end = run.updated;
  return {
    id: run.id,
    title: run.title,
    status: run.status,
    closed: !!run.closed || run.status === "cancelled",
    progress: run.progress || run.checkpoint?.completed || "",
    checkpoint: run.checkpoint?.next,
    capability: run.capability,
    budget: run.budget ?? {},
    workspaceId: run.workspaceId,
    result: run.result,
    error: run.error,
    files: run.artifacts ?? [],
    model_calls: Number(usage?.requests ?? 0),
    cost_usd: Number(usage?.cost ?? 0),
    seconds: run.created && end ? Math.max(0, (end - run.created) / 1000) : 0,
  };
}

function reportText(reports: ReturnType<typeof subagentReport>[]) {
  return `Subagent reports (reference only)\n${JSON.stringify(reports)}`;
}

export class Subagents {
  private work: TaskHost;
  private parent: RunContext;
  private depth: number;
  private task?: Item;
  private modelCarrier?: ModelCarrier;
  private _started = false;
  private steer?: Steer;
  private sent = new Map<string, number>();
  private subscribed = false;
  private awaited = new Set<string>();

  constructor(work: TaskHost, parent: RunContext, options: SubagentOptions) {
    this.work = work;
    this.parent = parent;
    this.depth = options.depth;
    this.task = options.task;
    this.modelCarrier = options.modelCarrier;
  }

  get started() {
    return this._started;
  }

  get canCreate() {
    return (
      this.parent.capability.spawnSubagents &&
      canDelegate(this.work.s, this.depth)
    );
  }

  private children(directOnly = false): Item[] {
    return this.work.s
      .all("run", this.parent.conversationId)
      .filter((run) =>
        directOnly
          ? run.role === "subagent" && run.parentRunId === this.parent.runId
          : this.owns(run),
      );
  }

  private owns(run: Item) {
    if (
      run.role !== "subagent" ||
      run.conversationId !== this.parent.conversationId
    )
      return false;
    if (run.parentRunId === this.parent.runId) return true;
    if (this.parent.role !== "primary") return false;
    const owner = this.work.s.get(String(run.parentRunId ?? ""));
    return (
      !!owner &&
      owner.kind === "run" &&
      owner.role === "primary" &&
      owner.conversationId === this.parent.conversationId
    );
  }

  get(id: string) {
    const run = this.work.s.need(id, "run");
    ensure(this.owns(run), "Select a subagent delegated by this assistant", 403);
    return run;
  }

  hasOwned() {
    return this.children().length > 0;
  }

  start(request: SubagentRequest): Item {
    const { s, workspaces } = this.work;
    ensure(
      this.parent.capability.spawnSubagents,
      "This execution cannot create subagents",
      403,
    );
    ensure(canDelegate(s, this.depth), "Delegation depth limit reached");
    const conversationId = this.parent.conversationId;
    ensure(conversationId, "Subagents require a conversation", 403);
    const conversation = s.need(conversationId, "conversation");

    // Validate model, effort, and budget BEFORE allocating an isolated workspace.
    const resolved = resolveTaskModel(
      s.prefs(),
      conversation,
      {
        backend: request.backend,
        model: request.model,
        effort: request.effort,
      },
      this.modelCarrier,
    );
    const model = resolved.model || undefined;
    let effort = resolved.effort || undefined;
    const backend = selectModel(resolved.backend, model);
    if (backend.startsWith("pi/")) {
      let levels: string[];
      try {
        ({ levels } = this.work.runtime.piModel(backend));
      } catch (error) {
        if (request.model !== undefined) {
          throw new Problem(
            `Model "${backend}" is not registered; omit model to reuse the current session's model or choose an available model`,
          );
        }
        throw error;
      }
      if (effort && !levels.includes(effort)) {
        if (request.effort !== undefined) {
          ensure(
            false,
            levels.length
              ? `Model "${backend}" does not support reasoning effort "${effort}"; supported levels: ${levels.join(", ")}`
              : `Model "${backend}" does not support reasoning effort`,
          );
        }
        effort = undefined;
      }
    }
    const limits = availableBudget(s, [
      this.parent.taskId,
      this.parent.parentRunId,
      this.parent.runId,
    ]);

    const id = uid("run");
    let workspace: WorkspaceRef | undefined = this.parent.workspace;
    let createdIsolatedId: string | undefined;
    const mode = request.workspace ?? "isolated";
    const baseCapability = subagentCapability(this.parent.capability);
    const capability: Capability = request.review
      ? {
          ...baseCapability,
          workspace:
            baseCapability.workspace === "none" ? "none" : "read",
        }
      : baseCapability;
    const projectId = workspace?.projectId;
    if (
      workspace &&
      mode === "isolated" &&
      !workspace.isolated &&
      projectId &&
      !workspace.ssh &&
      conversation.visibility !== "shared"
    ) {
      const project = s.need(projectId, "project");
      if (project.binding && project.directory) {
        workspace = workspaces.createIsolated(
          project,
          { type: "run", id },
          workspace,
        );
        createdIsolatedId = workspace.id;
      }
    }

    try {
      const run = s.put(
        "run",
        {
          role: "subagent",
          conversationId: this.parent.conversationId,
          parentRunId: this.parent.runId,
          taskId: this.parent.taskId ?? null,
          projectId: workspace?.projectId ?? this.parent.projectId,
          workspaceId: workspace?.id,
          title: request.task.slice(0, 80),
          goal: request.task,
          followUps: [],
          status: "queued",
          depth: this.depth + 1,
          backend,
          model,
          effort,
          authority: this.parent.authority,
          mode: this.parent.mode,
          capability,
          shared: this.parent.shared,
          source: "delegate",
          closed: false,
          previousGoal: null,
          previousResult: null,
          pendingInput: null,
          progress: "",
          submission: null,
          question: null,
          ...limits,
        },
        id,
      );
      this._started = true;
      this.work.scheduleDrain();
      return run;
    } catch (error) {
      if (createdIsolatedId) workspaces.release(createdIsolatedId);
      throw error;
    }
  }

  private notify = (event: { type?: string; ref?: string }) => {
    if (event.type !== "run.updated" || !event.ref) return;
    if (this.awaited.has(event.ref)) return;
    const run = this.work.s.get(event.ref);
    if (!run || !this.owns(run) || active(run)) return;
    if (this.sent.get(run.id) === run.revision) return;
    this.sent.set(run.id, run.revision);
    this.steer?.(reportText([subagentReport(this.work, run)]), () => {});
  };

  private subscribe() {
    const needed = !!this.steer;
    if (needed === this.subscribed) return;
    this.subscribed = needed;
    if (needed) this.work.s.events.on("event", this.notify);
    else this.work.s.events.off("event", this.notify);
  }

  listen(steer?: Steer) {
    this.steer = steer;
    this.subscribe();
  }

  get outstanding(): string[] {
    return this.children()
      .filter(active)
      .map((run) => run.id);
  }

  async wait(signal: AbortSignal, ids?: string[], timeout?: number) {
    const selected = ids?.length
      ? [...new Set(ids)]
      : this.children().map((run) => run.id);
    ensure(selected.length, "This assistant has no delegated subagents yet");
    const runs = () => selected.map((id) => this.get(id));
    signal.throwIfAborted();
    const remaining = runs().filter(active);
    if (remaining.length && timeout !== 0) {
      const parentTask = this.task;
      const slotToken = parentTask
        ? this.work.taskSlots.suspend(parentTask.id)
        : undefined;
      this.work.scheduleDrain();
      try {
        await this.waitUntilSettled(
          remaining.map((run) => run.id),
          signal,
          timeout,
        );
      } finally {
        if (parentTask && slotToken)
          await this.work.taskSlots.resume(
            parentTask.id,
            slotToken,
            signal,
            () => this.work.scheduleDrain(),
          );
      }
    }
    signal.throwIfAborted();
    const settled = runs();
    for (const run of settled) {
      if (!active(run)) this.sent.set(run.id, run.revision);
    }
    return Object.fromEntries(
      settled.map((run) => [run.id, subagentReport(this.work, run)]),
    );
  }

  private waitUntilSettled(
    ids: string[],
    signal: AbortSignal,
    timeout?: number,
  ) {
    const pending = new Set(ids);
    const { promise, resolve } = Promise.withResolvers<void>();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let finished = false;
    for (const id of pending) this.awaited.add(id);

    const listener = (event: { type?: string; ref?: string }) => {
      if (event.type !== "run.updated" || !event.ref || !pending.has(event.ref))
        return;
      const run = this.work.s.get(event.ref);
      if (run && active(run)) return;
      if (run) this.sent.set(run.id, run.revision);
      pending.delete(event.ref);
      if (!pending.size) finish();
    };
    const { events } = this.work.s;
    const finish = () => {
      if (finished) return;
      finished = true;
      if (timer) clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      events.off("event", listener);
      for (const id of ids) this.awaited.delete(id);
      resolve();
    };

    // Subscribe BEFORE checking current state so no completion event can be missed.
    events.on("event", listener);
    for (const id of [...pending]) {
      const run = this.work.s.get(id);
      if (!run || !active(run)) pending.delete(id);
    }
    if (!pending.size || signal.aborted) {
      finish();
      return promise;
    }
    if (timeout !== undefined)
      timer = setTimeout(finish, Math.max(0, timeout) * 1000);
    signal.addEventListener("abort", finish, { once: true });
    return promise;
  }

  send(id: string, text: string) {
    const { s } = this.work;
    const run = this.get(id);
    ensure(!run.closed, "Subagent has ended", 409);
    const existingFollowUps: FollowUpEntry[] = Array.isArray(run.followUps)
      ? run.followUps
      : [];
    if (active(run)) {
      const entry: FollowUpEntry = {
        id: uid("followup"),
        text,
        created: Date.now(),
        consumed: false,
      };
      const goal = `${run.goal}\n\nFollow-up requirement: ${text}`;
      const updated = s.patch(run.id, {
        goal,
        followUps: [...existingFollowUps, entry],
      });
      this.work.steering.get(run.id)?.(text, () => {
        const current = s.need(run.id, "run");
        if (current.status !== "running") return;
        const list: FollowUpEntry[] = Array.isArray(current.followUps)
          ? current.followUps
          : [];
        s.patch(run.id, {
          followUps: list.map((item) =>
            item.id === entry.id ? { ...item, consumed: true } : item,
          ),
        });
      });
      this.work.scheduleDrain();
      return updated;
    }
    ensure(run.status !== "cancelled", "Subagent was cancelled", 409);
    if (
      run.budget?.cost !== undefined &&
      (run.spent?.cost ?? 0) >= run.budget.cost
    )
      throw new TaskLimit("cost_exhausted", "Task cost limit reached");
    availableBudget(
      s,
      [run.taskId, run.parentRunId].filter(Boolean) as string[],
    );
    const previousGoal = String(run.goal ?? "");
    const goal = `${previousGoal}\n\n${text}`;
    const updated = s.patch(run.id, {
      status: "queued",
      closed: false,
      goal,
      previousGoal,
      pendingInput: text,
      followUps: existingFollowUps.map((item) => ({ ...item, consumed: true })),
      previousResult: run.result || run.error || run.previousResult,
      deadline: null,
      callsAtStart: run.spent?.calls ?? 0,
      submission: null,
      question: null,
      ...(this.parent.role === "primary"
        ? { parentRunId: this.parent.runId }
        : {}),
    });
    this.work.scheduleDrain();
    return updated;
  }

  cancel(id: string) {
    const { s } = this.work;
    const run = this.get(id);
    const controller = this.work.active.get(run.id);
    controller?.abort();
    const next = active(run)
      ? s.patch(run.id, { status: "cancelled", closed: true })
      : s.patch(run.id, { closed: true });
    if (!controller)
      finalizeOwnerWorkspaces(this.work, { type: "run", id: next.id });
    this.work.scheduleDrain();
    return subagentReport(this.work, next);
  }

  async followUp(signal: AbortSignal) {
    const states = await this.wait(signal, this.outstanding);
    return `${reportText(Object.values(states))}\nContinue the assigned work using these reports. Resolve outstanding issues and report the final result.`;
  }

  async close() {
    const { s } = this.work;
    for (const run of this.children(true)) {
      const controller = this.work.active.get(run.id);
      if (active(run) || controller) {
        controller?.abort();
        const next = s.patch(run.id, { status: "cancelled", closed: true });
        if (!controller)
          finalizeOwnerWorkspaces(this.work, { type: "run", id: next.id });
      } else if (!run.closed) {
        const next = s.patch(run.id, { closed: true });
        finalizeOwnerWorkspaces(this.work, { type: "run", id: next.id });
      } else finalizeOwnerWorkspaces(this.work, { type: "run", id: run.id });
    }
  }
}
