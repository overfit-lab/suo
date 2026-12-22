import {
  createTaskInput,
  type Item,
} from "../contracts/index.ts";
import {
  defaultPermission,
  type PermissionMode,
} from "../contracts/permissions.ts";
import type { Authority } from "../contracts/capability.ts";
import { primaryCapability, workerCapability } from "../contracts/capability.ts";
import type { RunContext } from "../contracts/run.ts";
import { defaultProjectId } from "../contracts/project.ts";
import { invalidateSessions } from "../runtimes/session.ts";
import { resolveTaskModel } from "../context/modelSettings.ts";
import {
  formatAgo,
  formatRunningFor,
  formatTime,
  resolveTimezone,
} from "../context/time.ts";
import { sourceAuthority } from "../policy/authority.ts";
import { finishTask } from "../events/outcomes.ts";
import {
  beginBudget,
  checkContinuation,
  limits,
  newTurn,
  selectModel,
  TaskLimit,
} from "./limits.ts";
import { turnLimitReached } from "../contracts/policies.ts";
import { ensure, Problem, uid } from "../storage/index.ts";
import type { Life } from "../core/life.ts";
import { runWorker } from "./worker.ts";

export type TaskOrigin =
  | {
      type: "conversation";
      conversationId: string;
      messageId?: string | null;
    }
  | { type: "task"; parentTaskId: string }
  | { type: "schedule"; scheduleId?: string; at?: number }
  | { type: "direct" };

export interface CreateTaskOptions {
  run?: RunContext;
  messageId?: string;
  source?: string;
  parentTask?: Item;
  scheduleId?: string;
  scheduleAt?: number;
  batchId?: string;
  authority?: Authority;
  mode?: PermissionMode;
  files?: string[];
}

function ownerCapability(work: Life) {
  const connectors = work.s
    .all("connector")
    .filter((connector) => connector.enabled)
    .map((connector) => connector.id);
  return primaryCapability({
    workspace: "shell",
    web: true,
    mcp: connectors,
    spawnSubagents: true,
  });
}

function resolveWorkspaceMode(input: unknown) {
  const value = String(input ?? "shared");
  ensure(
    ["shared", "isolated", "temp"].includes(value),
    "Select a valid workspace mode",
  );
  return value as "shared" | "isolated" | "temp";
}

export class Tasks {
  private work: Life;

  constructor(work: Life) {
    this.work = work;
  }

  create(
    conversationId: string,
    rawInput: unknown,
    options: CreateTaskOptions = {},
  ): Item {
    const { s, workspaces } = this.work;
    const conversation = s.need(conversationId, "conversation");
    const prefilled =
      rawInput && typeof rawInput === "object"
        ? {
            ...(rawInput as Record<string, unknown>),
            capability:
              (rawInput as Record<string, unknown>).capability ?? {},
          }
        : {};
    const opts = createTaskInput.parse(prefilled);
    ensure(opts.title.trim(), "Enter a task");
    const id = uid("task");
    const parentTask = options.parentTask;
    if (parentTask)
      ensure(
        parentTask.status === "running",
        "Parent task has ended",
        409,
      );
    const origin: TaskOrigin = parentTask
      ? { type: "task", parentTaskId: parentTask.id }
      : options.scheduleId
        ? {
            type: "schedule",
            scheduleId: options.scheduleId,
            ...(options.scheduleAt ? { at: options.scheduleAt } : {}),
          }
        : {
            type: "conversation",
            conversationId,
            messageId: options.messageId ?? null,
          };
    const parentCapability = options.run?.capability ?? ownerCapability(this.work);
    const capability = workerCapability(parentCapability, opts.capability);
    const mode =
      options.run?.mode ??
      options.mode ??
      conversation.permission ??
      defaultPermission;
    const authority: Authority =
      options.run?.authority ??
      options.authority ??
      (options.source
        ? sourceAuthority(s, conversationId, options.source)
        : options.scheduleId
          ? "own"
          : "owner");
    if (conversation.visibility === "shared") ensure(authority === "other", "Shared conversations keep external authority");

    const workspaceMode = resolveWorkspaceMode(opts.workspaceMode);
    let projectId =
      workspaceMode === "temp"
        ? null
        : (opts.projectId ?? conversation.projectId ?? defaultProjectId);
    let project = projectId ? s.need(projectId, "project") : undefined;
    if (capability.workspace !== "none") {
      if (workspaceMode === "temp") {
        projectId = null;
        project = undefined;
      } else {
        ensure(project?.binding && project.directory, "Select a connected project", 409);
        ensure(
          workspaceMode !== "isolated" || project.projectKind !== "ssh",
          "Isolated workspaces are available for local projects",
          409,
        );
      }
    }

    let workspaceId: string | undefined;
    if (capability.workspace !== "none") {
      if (workspaceMode === "temp") {
        workspaceId = workspaces.createTemp({ type: "task", id }).id;
      } else if (workspaceMode === "isolated") {
        const shared = workspaces.ensureShared(project!);
        workspaceId = workspaces.createIsolated(
          project!,
          { type: "task", id },
          shared,
        ).id;
      } else if (
        projectId &&
        projectId === conversation.projectId &&
        conversation.workspaceId
      ) {
        const inherited = workspaces.get(String(conversation.workspaceId));
        workspaceId = inherited?.id ?? workspaces.ensureShared(project!).id;
      } else workspaceId = workspaces.ensureShared(project!).id;
    }

    const files = opts.files ?? options.files ?? [];
    for (const fileId of files)
      ensure(
        s.need(fileId, "file").conversationId === conversationId,
        "No access to the attachment",
      );

    const resolved = resolveTaskModel(
      s.prefs(),
      conversation,
      { backend: opts.backend ?? undefined, model: opts.model, effort: opts.effort },
      parentTask,
    );
    const model = resolved.model || undefined;
    const effort = resolved.effort || undefined;
    const backend = selectModel(resolved.backend, model);
    const notify =
      opts.notify ?? (parentTask ? "note" : "on_done");
    const status = opts.auto ? "queued" : "pending_dispatch";
    const budget = limits(opts.budget, parentTask);
    return s.put(
      "task",
      {
        conversationId,
        title: opts.title,
        goal: opts.goal,
        backend,
        model,
        effort,
        status,
        mode,
        authority,
        source: options.source ?? null,
        origin,
        workspaceMode,
        workspaceId,
        projectId,
        binding: project?.binding,
        capability,
        requestCapability: opts.capability,
        notify,
        batchId:
          notify === "on_all_done"
            ? (options.batchId ?? options.run?.runId ?? id)
            : undefined,
        originRunId: options.run?.runId ?? null,
        files,
        progress: "",
        attempt: 0,
        runId: null,
        attemptId: null,
        continuationAt: 0,
        depth: parentTask ? (parentTask.depth ?? 0) + 1 : 0,
        ...budget,
      },
      id,
    );
  }

  verify(task: Item) {
    const { s, workspaces } = this.work;
    const conversation = s.need(task.conversationId, "conversation");
    ensure(!conversation.archived, "Restore the origin conversation first", 409);
    if (task.projectId)
      ensure(
        s.get(task.projectId)?.binding === task.binding && task.binding,
        "Project authorization expired",
        403,
      );
    if (!task.workspaceId) return;
    const workspace = workspaces.require(task.workspaceId);
    ensure(
      workspace.binding === task.binding ||
        (!task.projectId && workspace.kind === "temp"),
      "Workspace authorization expired",
      403,
    );
    workspaces.verify(workspace);
  }

  async background(task: Item) {
    const current = this.work.s.need(task.id, "task");
    if (this.work.active.has(current.id) || current.status !== "queued") return;
    await runWorker(this.work, current);
  }

  control(id: string, op: string, patch: Record<string, unknown> = {}): Item {
    const { s, workspaces } = this.work;
    const old = s.need(id, "task");
    ensure(
      patch.expectedRevision === undefined ||
        patch.expectedRevision === old.revision,
      "Task changed; refresh",
      409,
    );
    ensure(!old.closed, "Task has ended", 409);
    const changes: Record<string, unknown> = {};
    if (op === "retry" && turnLimitReached(old.status, old.budget))
      op = "continue";
    if (op === "send") {
      const note = String(patch.note ?? "").trim();
      ensure(
        note && note.length <= 16000,
        "Enter a follow-up requirement of up to 16000 characters",
      );
      if (["waiting_input", "budget_exhausted", "cost_exhausted", "wall_time_exhausted", "completed", "failed", "needs_review"].includes(old.status))
        return this.control(id, "continue", {
          note,
          expectedRevision: old.revision,
        });
      ensure(
        ["queued", "pending_dispatch", "running"].includes(old.status),
        "Select a task that can continue",
        409,
      );
      const next = s.patch(id, {
        goal: `${old.goal}\n\nFollow-up requirement: ${note}`,
      });
      if (old.status === "running" && old.runId) {
        this.work.steering.get(String(old.runId))?.(note, () => {
          const current = s.need(id, "task");
          if (current.status === "running" && current.runId === old.runId)
            s.patch(id, {
              receivedLength: Math.max(
                current.receivedLength ?? 0,
                next.goal.length,
              ),
              submission: null,
              question: null,
            });
        });
      }
      return next;
    }
    if (
      ["start", "resume", "retry", "continue"].includes(op) &&
      old.workspaceId
    ) {
      const workspace = workspaces.require(String(old.workspaceId));
      ensure(
        workspace.binding === old.binding ||
          (!old.projectId && workspace.kind === "temp"),
        "Workspace authorization expired; assign the task again",
        403,
      );
      workspaces.verify(workspace);
    }
    if (op === "continue") {
      const limit = turnLimitReached(old.status, old.budget);
      ensure(
        limit ||
          ["waiting_input", "completed", "failed", "needs_review"].includes(
            old.status,
          ),
        "Select a task that can continue",
      );
      checkContinuation(s, old);
      const note =
        String(patch.note ?? "").trim() ||
        "Continue from the existing progress and report the result.";
      ensure(
        note.length <= 16000,
        "Follow-up requirement must be at most 16000 characters",
      );
      changes.status = "queued";
      changes.error = "";
      changes.closed = false;
      changes.goal = `${old.goal}\n\n${note}`;
      changes.continuationAt = old.goal.length;
      changes.previousResult =
        old.question || old.result || old.previousResult;
      changes.previousArtifacts = old.artifacts;
      changes.files = [
        ...new Set([...old.files, ...(old.artifacts ?? [])]),
      ];
    } else if (op === "cancel") {
      ensure(
        !["completed", "cancelled"].includes(old.status) ||
          old.status === "completed",
        "Cannot cancel in the current state",
      );
      for (const child of s.all("task", old.conversationId))
        if (
          child.parentTask === id &&
          !child.closed &&
          !["completed", "cancelled"].includes(child.status)
        )
          this.control(child.id, "cancel");
      this.work.active.get(id)?.abort();
      if (old.runId) {
        for (const run of s.all("run", old.conversationId))
          if (run.parentRunId === old.runId && ["queued", "running"].includes(run.status))
            this.work.active.get(run.id)?.abort();
      }
      invalidateSessions(s, old.conversationId, id);
      if (old.status === "completed") {
        changes.closed = true;
        return s.patch(id, changes, patch.expectedRevision as number | undefined);
      }
      changes.status = "cancelled";
      changes.closed = true;
      return finishTask(s, id, "cancelled", changes);
    } else if (op === "complete") {
      ensure(
        ["pending_dispatch", "waiting_input", "needs_review"].includes(
          old.status,
        ),
        "Review the task first",
      );
      changes.status = "completed";
      changes.result = "Confirmed complete by the user";
    } else if (op === "resume") {
      ensure(
        old.status === "needs_review" && patch.confirmed === true,
        "Review the executed operations first",
      );
      changes.status = "queued";
      changes.error = "";
    } else if (op === "retry" || op === "start") {
      ensure(
        ["failed", "blocked", "pending_dispatch", "waiting_input", "cancelled"].includes(
          old.status,
        ),
        "Cannot dispatch in the current state",
      );
      changes.status = "queued";
      changes.error = "";
      changes.closed = false;
      if (typeof patch.backend === "string") changes.backend = patch.backend;
      if (Array.isArray(patch.files)) {
        ensure(patch.files.length <= 12, "Invalid attachment count");
        for (const fileId of patch.files)
          ensure(
            s.need(String(fileId), "file").conversationId === old.conversationId,
            "Attachment does not belong to this task",
          );
        changes.files = patch.files;
      }
      if (typeof patch.note === "string" && patch.note.trim())
        changes.goal = [old.goal, old.question, patch.note]
          .filter(Boolean)
          .join("\n");
    } else if (op === "progress") {
      ensure(old.status === "running", "Task has ended");
      changes.progress = patch.progress;
      changes.checkpoint = {
        completed: patch.progress,
        next: patch.next,
        runId: old.runId,
        at: Date.now(),
      };
    } else throw new Problem("Invalid task operation");
    if (op === "complete")
      return finishTask(s, id, String(changes.status), changes);
    if (changes.status === "queued") Object.assign(changes, newTurn(old));
    return s.patch(id, changes, patch.expectedRevision as number | undefined);
  }
}

export function taskView(task: Item, timezone?: string, now = Date.now()) {
  const zone = resolveTimezone(timezone);
  const started = task.created;
  return {
    id: task.id,
    title: task.title,
    goal: task.goal,
    status: task.status,
    progress: task.progress,
    checkpoint: task.checkpoint
      ? { completed: task.checkpoint.completed, next: task.checkpoint.next }
      : undefined,
    question: task.question,
    result: task.result,
    error: task.error,
    files: task.files,
    artifacts: task.artifacts,
    capability: task.capability,
    workspaceMode: task.workspaceMode,
    due: task.due,
    budget: task.budget,
    createdAt: formatTime(task.created, zone),
    updatedAt: formatTime(task.updated, zone),
    createdAgo: formatAgo(task.created, now),
    updatedAgo: formatAgo(task.updated, now),
    ...(task.status === "running"
      ? { runningFor: formatRunningFor(started, now) }
      : {}),
  };
}
