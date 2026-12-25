import { createTaskInput, type Item } from "../contracts/index.ts";
import {
  defaultPermission,
  type PermissionMode,
} from "../contracts/permissions.ts";
import type { Authority } from "../contracts/capability.ts";
import {
  primaryCapability,
  workerCapability,
} from "../contracts/capability.ts";
import type { RunContext } from "../contracts/run.ts";
import { defaultProjectId } from "../contracts/project.ts";
import { resolveTaskModel } from "../context/modelSettings.ts";
import { sourceAuthority } from "../policy/authority.ts";
import { finishTask } from "./outcomes.ts";
import {
  limits,
  selectModel,
  TaskLimit,
} from "../autonomy/limits.ts";
import { finalizeOwnerWorkspaces } from "./runs.ts";
import { ensure, uid } from "../storage/index.ts";
import type { TaskHost } from "./types.ts";
import { targetConversation } from "./triggers.ts";
import { controlTask } from "./control.ts";
import { runWorker } from "./worker.ts";

export interface TaskOrigin {
  type: "conversation";
  conversationId: string;
  historyRevision?: number;
  messageId?: string | null;
}

export interface CreateTaskOptions {
  run?: RunContext;
  messageId?: string;
  source?: string;
  batchId?: string;
  authority?: Authority;
  mode?: PermissionMode;
  files?: string[];
}

function ownerCapability(work: TaskHost) {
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
  private work: TaskHost;

  constructor(work: TaskHost) {
    this.work = work;
  }

  private parseCreateInput(rawInput: unknown) {
    const prefilled =
      rawInput && typeof rawInput === "object"
        ? {
            ...(rawInput as Record<string, unknown>),
            capability: (rawInput as Record<string, unknown>).capability ?? {},
          }
        : {};
    return createTaskInput.parse(prefilled);
  }

  createSync(
    conversationId: string,
    rawInput: unknown,
    options: CreateTaskOptions = {},
    prepared?: { id: string; workspaceId: string },
  ): Item {
    const opts = this.parseCreateInput(rawInput);
    const id = prepared?.id ?? uid("task");
    return this.work.s.tx(() =>
      this.createAssignment(
        conversationId,
        opts,
        options,
        id,
        prepared?.workspaceId,
      ),
    );
  }

  async create(
    conversationId: string,
    rawInput: unknown,
    options: CreateTaskOptions = {},
  ): Promise<Item> {
    const opts = this.parseCreateInput(rawInput);
    const id = uid("task");
    let prepared: { id: string; workspaceId: string } | undefined;
    const parentCapability =
      options.run?.capability ?? ownerCapability(this.work);
    const capability = workerCapability(parentCapability, opts.capability);
    if (
      opts.workspaceMode === "isolated" &&
      capability.workspace !== "none"
    ) {
      const { s, workspaces } = this.work;
      const conversation = s.need(conversationId, "conversation");
      const projectId =
        opts.projectId ?? conversation.projectId ?? defaultProjectId;
      const project = s.get(projectId);
      ensure(
        project?.binding && project.directory,
        "Select a connected project",
        409,
      );
      ensure(
        project.projectKind !== "ssh",
        "Isolated workspaces are available for local projects",
        409,
      );
      const shared = workspaces.ensureShared(project);
      const workspace = await workspaces.createIsolated(
        project,
        { type: "task", id },
        shared,
      );
      prepared = { id, workspaceId: workspace.id };
    }
    try {
      return this.work.s.tx(() =>
        this.createAssignment(
          conversationId,
          opts,
          options,
          id,
          prepared?.workspaceId,
        ),
      );
    } catch (error) {
      if (prepared) this.work.workspaces.release(prepared.workspaceId);
      throw error;
    }
  }

  private createAssignment(
    owner: string,
    opts: ReturnType<typeof createTaskInput.parse>,
    options: CreateTaskOptions,
    id: string,
    preparedWorkspaceId?: string,
  ) {
    const { s, workspaces } = this.work;
    const conversation = targetConversation(
      this.work,
      owner,
      opts.title,
      opts.target,
    );
    const conversationId = conversation.id;
    const origin: TaskOrigin = {
      type: "conversation",
      conversationId: owner,
      historyRevision: s.need(owner).historyRevision,
      messageId: options.messageId ?? null,
    };
    const parentCapability =
      options.run?.capability ?? ownerCapability(this.work);
    const capability = workerCapability(parentCapability, opts.capability);
    const mode =
      options.run?.mode ??
      options.mode ??
      conversation.permission ??
      defaultPermission;
    const authority: Authority =
      options.run?.authority ??
      options.authority ??
      (options.source ? sourceAuthority(s, owner, options.source) : "owner");
    if (conversation.visibility === "shared")
      ensure(
        authority === "other",
        "Shared conversations keep external authority",
      );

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
        ensure(
          project?.binding && project.directory,
          "Select a connected project",
          409,
        );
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
        ensure(preparedWorkspaceId, "Failed to prepare isolated workspace", 500);
        workspaceId = preparedWorkspaceId;
      } else if (
        projectId &&
        projectId === conversation.projectId &&
        conversation.workspaceId
      ) {
        const inherited = workspaces.get(String(conversation.workspaceId));
        workspaceId = inherited?.id ?? workspaces.ensureShared(project!).id;
      } else workspaceId = workspaces.ensureShared(project!).id;
    }

    const attachments = opts.files ?? options.files ?? [];
    const files =
      conversationId === owner
        ? attachments
        : attachments.map((file) =>
            this.work.conversations.copyFile(file, owner, conversationId),
          );
    for (const fileId of files)
      ensure(
        s.need(fileId, "file").conversationId === conversationId,
        "No access to the attachment",
      );

    const resolved = resolveTaskModel(s.prefs(), conversation, {
      backend: opts.backend ?? undefined,
      model: opts.model,
      effort: opts.effort,
    });
    const model = resolved.model || undefined;
    const effort = resolved.effort || undefined;
    const backend = selectModel(resolved.backend, model);
    const notify = opts.notify ?? "on_done";
    const status = opts.auto ? "queued" : "pending_dispatch";
    const budget = limits(opts.budget);
    if (opts.target === "new")
      s.add(conversationId, "user", opts.goal, { taskId: id, files }, "worker");
    return s.put(
      "task",
      {
        conversationId,
        title: opts.title,
        executor: "worker",
        target: opts.target,
        trigger: { kind: "manual", sourceId: id },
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
        followUps: [],
        previousGoal: null,
        pendingInput: null,
        depth: 0,
        ...budget,
      },
      id,
    );
  }

  verify(task: Item) {
    const { s, workspaces } = this.work;
    const conversation = s.need(task.conversationId, "conversation");
    ensure(
      !conversation.archived,
      "Restore the origin conversation first",
      409,
    );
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
    if (
      current.executor === "conversation" ||
      (current.target === "new" &&
        this.work.live.has(current.conversationId)) ||
      current.status !== "queued" ||
      (current.runId && this.work.active.has(String(current.runId)))
    )
      return;
    await runWorker(this.work, current);
  }

  control(id: string, op: string, patch: Record<string, unknown> = {}): Item {
    return controlTask(this.work, id, op, patch);
  }
}

export { taskView } from "./view.ts";
