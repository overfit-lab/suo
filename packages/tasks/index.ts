import { invalidateSessions } from "../runtimes/session.ts";
import { turnLimitReached } from "../contracts/policies.ts";
import { executionChat } from "../context/projectScope.ts";
import { resolveTaskModel } from "../context/modelSettings.ts";
import { sourceAuthority } from "../permissions/authority.ts";
import {
  canDelegate,
  checkContinuation,
  limits,
  newTurn,
  selectModel,
} from "./limits.ts";
import {
  currentWorkspace,
  projectWorkspace,
  taskWorkspace,
  verifyWorkspace,
  visibleProjects,
} from "../permissions/projects.ts";
import {
  directoryPath,
  inspectDirectory,
  sameDirectory,
  type Workspace,
} from "../permissions/directories.ts";
import { finishTask } from "../events/outcomes.ts";

import type { WorkspacePlan } from "../permissions/workspace.ts";
import type { Life } from "../core/life.ts";
import { taskAccess, type Item } from "../contracts/index.ts";
import { ensure, Problem, type Store } from "../storage/index.ts";
function requestedTaskAccess(opts: Record<string, unknown>) {
  const access = taskAccess.parse(opts.access ?? {});
  return {
    web: access.web,
    workspace:
      access.workspace ??
      (opts.directory !== undefined || opts.projectId !== undefined
        ? ("read" as const)
        : ("none" as const)),
  };
}
export function planTask(
  store: Store,
  chat: string,
  args: Record<string, any>,
): WorkspacePlan | undefined {
  const access = requestedTaskAccess(args);
  if (access.workspace === "none") {
    ensure(
      args.projectId === undefined && args.directory === undefined,
      "Specify directory access",
    );
    return;
  }
  if (args.projectId !== undefined) {
    ensure(
      args.directory === undefined,
      "Specify either a project or a directory",
    );
    const grant = projectWorkspace(
      visibleProjects(store, chat).find((p) => p.id === args.projectId),
    );
    ensure(grant, "Select a connected project", 403);
    return { grant };
  }
  if (args.directory) {
    const target = inspectDirectory(directoryPath(args.directory));
    const registered = visibleProjects(store, chat).find(
      (p) =>
        p.projectKind === "folder" && p.binding && sameDirectory(p, target),
    );
    return { grant: registered ? projectWorkspace(registered)! : target };
  }
  return { grant: currentWorkspace(store, chat) };
}
export function task(
  this: Life,
  chat: string,
  title: string,
  opts: Record<string, any> = {},
  authorized?: Workspace,
  permissionRevision?: number,
  parent?: Item,
) {
  ensure(title.trim(), "Enter a task");
  const row = executionChat(this.s, chat);
  const depth = (parent?.depth ?? 0) + Number(!!opts.delegated);
  ensure(
    !parent || (parent.chat === chat && parent.status === "running"),
    "Parent task has ended",
  );
  if (opts.delegated) ensure(canDelegate(this.s, parent), "Delegation depth limit reached");
  ensure(
    !opts.workspace || ["new", "share"].includes(opts.workspace),
    "Select a valid workspace mode",
  );
  const resolved = resolveTaskModel(this.s.prefs(), row, opts, parent);
  const model = resolved.model || undefined;
  const effort = resolved.effort || undefined;
  const backend = selectModel(resolved.backend, model);
  const access = requestedTaskAccess(opts);
  const plan = authorized
    ? { grant: authorized }
    : planTask(this.s, chat, { ...opts, title });
  const workspace = plan && "grant" in plan ? plan.grant : undefined;
  const workspaceRequest = plan && "request" in plan ? plan.request : undefined;
  if (workspace?.ssh)
    ensure(opts.workspace !== "new", "Use the shared workspace for SSH directories");
  if (parent)
    ensure(
      access.workspace === "none" || !!workspace,
      "Confirm the parent task workspace first",
      403,
    );
  const status = opts.auto ? "queued" : "pending_dispatch";
  const relation = opts.relation ?? "worker";
  ensure(["sub", "new", "worker"].includes(relation), "Select a valid task relation");
  const notify =
    opts.notify ??
    (relation === "sub"
      ? "on_all_done"
      : relation === "new"
        ? "none"
        : "on_done");
  const files = opts.files || [];
  for (const f of files)
    ensure(this.s.need(f, "file").chat === chat, "No access to the attachment");
  return this.s.put("task", {
    chat,
    title,
    backend,
    status,
    goal: opts.goal || title,
    model,
    effort,
    workspace: opts.workspace ?? "share",
    ...limits(opts.budget, parent),
    delegated: !!opts.delegated,
    depth,
    inheritedCopy: workspace?.copy ? workspace : undefined,
    access,
    workspaceRequest,
    permissionRevision:
      workspace || workspaceRequest
        ? (permissionRevision ?? row.agentRevision ?? 0)
        : undefined,
    projectId:
      workspace?.projectId ?? (opts.delegated ? row.projectId : undefined),
    binding:
      workspace?.binding ??
      (opts.delegated && row.projectId
        ? this.s.need(row.projectId, "project").binding
        : undefined),
    temporaryWorkspace: workspace && !workspace.binding ? workspace : undefined,
    files,
    progress: "",
    attempt: 0,
    relation,

    due: opts.due || null,
    notify,
    batchId: notify === "on_all_done" ? opts.batchId : undefined,
    source: parent?.source ?? opts.source,
    authority: parent?.authority ?? sourceAuthority(this.s, chat, opts.source),
  });
}
function canContinue(task: Item) {
  return (
    turnLimitReached(task.status) ||
    (task.delegated && ["completed", "waiting_input"].includes(task.status))
  );
}

export function controlTask(
  this: Life,
  id: string,
  op: string,
  patch: any = {},
): Item {
  const old = this.s.need(id, "task");
  ensure(
    patch.expectedRevision === undefined ||
      patch.expectedRevision === old.revision,
    "Task changed; refresh",
    409,
  );
  ensure(!old.closed, "Subtask has ended", 409);
  const changes: Record<string, any> = {};
  if (op === "retry" && turnLimitReached(old.status)) op = "continue";
  if (op === "send") {
    const note = patch.note?.trim();
    ensure(note && note.length <= 16000, "Enter a follow-up requirement of up to 16000 characters");
    if (canContinue(old))
      return controlTask.call(this, id, "continue", {
        note,
        expectedRevision: old.revision,
      });
    if (old.status === "waiting_input")
      return controlTask.call(this, id, "retry", {
        note,
        expectedRevision: old.revision,
      });
    ensure(
      ["queued", "running"].includes(old.status),
      "Select a queued, running or waiting task",
      409,
    );
    ensure(
      !old.temporaryWorkspace && !old.workspaceRequest,
      "Reassign the task after its authorization scope is settled",
      403,
    );
    const next = this.s.patch(id, {
      goal: `${old.goal}\n\nFollow-up requirement: ${note}`,
    });
    if (old.status === "running") {
      this.steering.get(old.runId)?.(note, () => {
        const current = this.s.need(id, "task");
        if (current.status === "running" && current.runId === old.runId)
          this.s.patch(id, {
            receivedLength: Math.max(current.receivedLength, next.goal.length),
            submission: null,
            question: null,
          });
      });
    }
    return next;
  }
  if (
    ["start", "resume", "retry", "continue"].includes(op) &&
    old.access.workspace !== "none" &&
    !old.workspaceRequest
  ) {
    const grant = taskWorkspace(this.s, old);
    ensure(
      grant && grant.binding === old.binding,
      "Directory authorization expired; assign the task again",
      403,
    );
    verifyWorkspace(this.s, old.chat, grant);
    if (old.temporaryWorkspace)
      ensure(
        !patch.note && (!patch.backend || patch.backend === old.backend),
        "Request directory access again after changing the task",
        403,
      );
  }
  if (op === "continue") {
    ensure(canContinue(old), "Select a task that can continue");
    checkContinuation(this.s, old);
    const note = patch.note?.trim() || "Continue from the existing progress and report the result.";
    ensure(note.length <= 16000, "Follow-up requirement must be at most 16000 characters");
    changes.status = "queued";
    changes.error = "";
    changes.goal = `${old.goal}\n\n${note}`;
    changes.continuationAt = old.goal.length;
    changes.previousResult = old.question || old.result || old.previousResult;
    changes.previousArtifacts = old.artifacts;
    changes.files = [...new Set([...old.files, ...(old.artifacts ?? [])])];
  } else if (op === "cancel") {
    ensure(
      (old.delegated && old.status === "completed") ||
        !["completed", "cancelled", "needs_review"].includes(old.status),
      "Cannot cancel in the current state",
    );
    for (const child of this.s.all("task", old.chat))
      if (
        child.parentTask === id &&
        !child.closed &&
        (canContinue(child) ||
          ["queued", "running", "waiting_input", "pending_dispatch"].includes(
            child.status,
          ))
      )
        this.controlTask(child.id, "cancel");
    this.active.get(id)?.abort();
    invalidateSessions(this.s, old.chat, id);
    if (old.status === "completed") return this.s.patch(id, { closed: true });
    changes.status = "cancelled";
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
      ["failed", "blocked", "pending_dispatch", "waiting_input"].includes(
        old.status,
      ),
      "Cannot dispatch in the current state",
    );
    changes.status = "queued";
    changes.error = "";
    if (patch.backend) changes.backend = patch.backend;
    if (patch.files) {
      ensure(
        Array.isArray(patch.files) && patch.files.length <= 12,
        "Invalid attachment count",
      );
      for (const file of patch.files)
        ensure(this.s.need(file, "file").chat === old.chat, "Attachment does not belong to this task");
      changes.files = patch.files;
    }
    if (patch.relation) {
      ensure(
        ["worker", "new", "sub"].includes(patch.relation),
        "Select a valid task relation",
      );
      changes.relation = patch.relation;
    }
    if (patch.note)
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
  if (op === "complete" || op === "cancel")
    return finishTask(this.s, id, changes.status, changes);
  if (changes.status === "queued") Object.assign(changes, newTurn(old));
  return this.s.patch(id, changes, patch.expectedRevision);
}
