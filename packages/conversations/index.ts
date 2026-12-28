import {
  conversationChanges,
  createConversation,
  mainConversationId,
  type Item,
  type Message,
} from "../contracts/index.ts";
import {
  defaultPermission,
  isReadOnly,
  permissionValues,
} from "../contracts/permissions.ts";
import { defaultProjectId } from "../contracts/project.ts";
import { invalidateSessions } from "../runtimes/session.ts";
import type { Memory } from "../memory/index.ts";
import type { Workspaces } from "../workspaces/index.ts";
import type { WorkspaceRef } from "../contracts/workspace.ts";
import { Store, ensure, uid } from "../storage/index.ts";
import { forkContext, forkPoint } from "../context/fork.ts";
import { newConversationRecord } from "./record.ts";
import { artifactPath, copyFile, readFile, saveFile } from "./files.ts";
import { sendMessage } from "./messaging.ts";
import { removeConversation } from "./removal.ts";
import { context, reference } from "../context/assembly.ts";
import { rewind, trimHistory } from "./history.ts";
export { sanitize } from "../shared/primitives.ts";

export class Conversations {
  s: Store;
  memory: Memory;
  workspaces: Workspaces;

  constructor(store: Store, memory: Memory, workspaces: Workspaces) {
    this.s = store;
    this.memory = memory;
    this.workspaces = workspaces;
  }

  bootstrap() {
    const defaultProject = this.s.need(defaultProjectId, "project");
    this.ensureMain(defaultProject);
  }

  private ensureMain(project: Item): Item {
    const workspace =
      (project.workspaceId
        ? this.workspaces.get(String(project.workspaceId))
        : undefined) ?? this.workspaces.ensureShared(project);
    const existing = this.s.get(mainConversationId);
    if (!existing)
      return this.s.put(
        "conversation",
        newConversationRecord({
          title: "主对话",
          named: true,
          projectId: defaultProjectId,
          workspaceMode: "shared",
          workspaceId: workspace.id,
          permission: defaultPermission,
        }),
        mainConversationId,
      );
    if (
      existing.projectId === defaultProjectId &&
      existing.workspaceId === workspace.id
    )
      return existing;
    return this.s.patchQuiet(mainConversationId, {
      projectId: defaultProjectId,
      workspaceMode: "shared",
      workspaceId: workspace.id,
    });
  }

  private validateNew(input: unknown) {
    const opts = createConversation.parse(input);
    const source = opts.forkFrom
      ? this.s.need(opts.forkFrom.conversationId, "conversation")
      : undefined;
    const projectId = opts.projectId ?? source?.projectId ?? defaultProjectId;
    const project = this.s.need(projectId, "project");
    ensure(
      project.binding && project.directory,
      "Select a connected project",
      409,
    );
    ensure(
      opts.workspaceMode !== "isolated" || project.projectKind !== "ssh",
      "Isolated workspaces are available for local projects",
      409,
    );
    if (opts.forkFrom && source) {
      ensure(
        source.projectId === project.id,
        "Fork within the same project",
        409,
      );
      ensure(
        source.visibility === "private",
        "请选择私人对话作为分叉来源",
        403,
      );
    }
    return { opts, source, project };
  }

  private insertConversation(
    id: string,
    opts: ReturnType<typeof createConversation.parse>,
    source: Item | undefined,
    project: Item,
    workspaceId: string,
    by: string,
  ): Item {
    const parentId = source?.id ?? opts.parentId;
    const permission =
      opts.permission && permissionValues.includes(opts.permission)
        ? opts.permission
        : (source?.permission ?? defaultPermission);
    return this.s.put(
      "conversation",
      newConversationRecord({
        title: opts.title || (source ? `分叉 · ${source.title}` : "新对话"),
        named: !!opts.title,
        projectId: project.id,
        workspaceMode: opts.workspaceMode,
        workspaceId,
        parentId,
        permission,
        backend: opts.backend,
        model: opts.model ?? undefined,
        effort: opts.effort ?? undefined,
        preset: opts.preset,
        background: opts.background,
        isolatedContext: opts.isolatedContext,
        forkPoint:
          source && opts.forkFrom
            ? forkPoint(this.s, source, opts.forkFrom)
            : undefined,
        by,
      }),
      id,
    );
  }

  async prepareIsolated(
    input: unknown,
  ): Promise<{ id: string; workspaceId: string } | undefined> {
    const { opts, project } = this.validateNew(input);
    if (opts.workspaceMode !== "isolated") return undefined;
    const id = uid("conversation");
    const shared = this.workspaces.ensureShared(project);
    const workspace = await this.workspaces.createIsolated(
      project,
      { type: "conversation", id },
      shared,
    );
    return { id, workspaceId: workspace.id };
  }

  new(
    input: unknown,
    by = "owner",
    prepared?: { id: string; workspaceId: string },
  ): Item {
    const { opts, source, project } = this.validateNew(input);
    ensure(
      opts.workspaceMode !== "isolated" || prepared,
      "Use conversations.create() for isolated workspaces",
      500,
    );
    const id = prepared?.id ?? uid("conversation");
    return this.s.tx(() => {
      const workspaceId =
        prepared?.workspaceId ?? this.workspaces.ensureShared(project).id;
      return this.insertConversation(id, opts, source, project, workspaceId, by);
    });
  }

  async create(input: unknown, by = "owner"): Promise<Item> {
    const prepared = await this.prepareIsolated(input);
    try {
      return this.new(input, by, prepared);
    } catch (error) {
      if (prepared) this.workspaces.release(prepared.workspaceId);
      throw error;
    }
  }

  change(id: string, patch: unknown): Item {
    const conversation = this.s.need(id, "conversation");
    const { expectedRevision, expectedAgentRevision, ...changes } =
      conversationChanges.parse(patch);
    const agentFields = ["backend", "model", "effort", "permission"];
    const keys = Object.keys(changes);
    if (expectedAgentRevision !== undefined) {
      ensure(
        keys.every((key) => agentFields.includes(key)),
        "Update assistant settings separately",
      );
      ensure(
        expectedAgentRevision === (conversation.agentRevision ?? 0),
        "Assistant settings updated; refresh and try again",
        409,
      );
    }
    if ("backend" in changes && changes.backend !== conversation.backend) {
      changes.model ??= null;
      changes.effort ??= null;
    }
    if (changes.permission)
      ensure(
        permissionValues.includes(changes.permission),
        "Choose an available permission mode",
      );
    if ("model" in changes && changes.model !== conversation.model)
      changes.effort ??= null;
    ensure(
      !(id === mainConversationId && changes.archived),
      "The main conversation cannot be archived",
    );
    const scopeChanged =
      "permission" in changes &&
      isReadOnly(changes.permission) !== isReadOnly(conversation.permission);
    const updated = this.s.patch(
      id,
      {
        ...changes,
        ...(scopeChanged ? { contextUsage: null } : {}),
        ...(keys.some((key) => agentFields.includes(key))
          ? { agentRevision: (conversation.agentRevision ?? 0) + 1 }
          : {}),
        ...(changes.title ? { named: true, titleSource: null } : {}),
      },
      expectedRevision,
    );
    if (updated.archived || scopeChanged) invalidateSessions(this.s, id);
    if (!conversation.archived && updated.archived)
      this.s.events.emit("conversation.archived", { conversationId: id });
    return updated;
  }

  seed(id: string) {
    return forkContext(this.s, this.s.need(id, "conversation"));
  }

  workspace(id: string): WorkspaceRef {
    const conversation = this.s.need(id, "conversation");
    ensure(conversation.workspaceId, "Conversation has no workspace", 403);
    return this.workspaces.require(String(conversation.workspaceId));
  }

  path = artifactPath;
  file = saveFile;
  copyFile = copyFile;
  readFile = readFile;
  remove = removeConversation;
  send = sendMessage;
  reference = reference;
  context = context;
  rewind = rewind;
  trimHistory = trimHistory;
}

export type { Message };
