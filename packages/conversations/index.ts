import { rmSync, readFileSync, writeFileSync } from "node:fs";
import { join, basename } from "node:path";
import {
  conversationChanges,
  createConversation,
  postMessage,
  type Item,
  type Message,
} from "../contracts/index.ts";
import { defaultPermission, permissionValues } from "../contracts/permissions.ts";
import { defaultProjectId } from "../contracts/project.ts";
import { isTerminalTaskStatus } from "../contracts/tasks.ts";
import { finalizeOwnerWorkspaces } from "../execution/runs.ts";
import { invalidateSessions } from "../runtimes/session.ts";
import type { Memory } from "../memory/index.ts";
import type { Workspaces } from "../workspaces/index.ts";
import type { WorkspaceRef } from "../workspaces/types.ts";
import { Store, ensure, uid } from "../storage/index.ts";
import { context, reference, short } from "../context/assembly.ts";
import { rewind, trimHistory } from "../context/history.ts";

export function sanitize(row: Item): Item {
  const {
    savedCopies,
    snapshot,
    program,
    test,
    check,
    examples,
    versions,
    config,
    ...publicFields
  } = row;
  return publicFields;
}

function forkSummary(s: Store, sourceConversationId: string, throughSeq: number) {
  return s
    .messages(sourceConversationId, throughSeq + 1, 24)
    .filter((row) => row.status === "done" && !row.meta.suppressed)
    .map((row) => `${row.role === "user" ? "User" : "Assistant"}: ${short(row.text)}`)
    .join("\n\n");
}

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
      (project.workspaceId ? this.workspaces.get(String(project.workspaceId)) : undefined) ??
      this.workspaces.ensureShared(project);
    const existing = this.s.get("main");
    if (!existing) {
      const main = this.s.put(
        "conversation",
        {
          title: "主对话",
          kind: "main",
          named: true,
          projectId: defaultProjectId,
          workspaceMode: "shared",
          workspaceId: workspace.id,
          visibility: "private",
          permission: defaultPermission,
          archived: false,
          pinned: false,
          lastSeq: 0,
          read: 0,
          preview: "",
          activity: Date.now(),
          historyRevision: 0,
          agentRevision: 0,
        },
        "main",
      );
      this.s.patchQuiet(defaultProjectId, { conversationId: "main" });
      return main;
    }
    const corrected = {
      kind: "main",
      projectId: defaultProjectId,
      workspaceMode: "shared",
      workspaceId: workspace.id,
    };
    if (
      existing.kind !== "main" ||
      existing.projectId !== defaultProjectId ||
      existing.workspaceId !== workspace.id
    ) {
      const updated = this.s.patchQuiet("main", corrected);
      this.s.patchQuiet(defaultProjectId, { conversationId: "main" });
      return updated;
    }
    if (project.conversationId !== "main")
      this.s.patchQuiet(defaultProjectId, { conversationId: "main" });
    return existing;
  }

  new(input: unknown, by = "owner"): Item {
    const opts = createConversation.parse(input);
    let parent: Item | undefined;
    if (opts.parentId) {
      parent = this.s.need(opts.parentId, "conversation");
      ensure(!parent.archived, "The parent conversation is archived", 409);
    }
    const source = opts.forkFrom
      ? this.s.need(opts.forkFrom.conversationId, "conversation")
      : undefined;
    const projectId =
      opts.projectId ?? parent?.projectId ?? source?.projectId ?? defaultProjectId;
    const project = this.s.need(projectId, "project");
    ensure(project.binding && project.directory, "Select a connected project", 409);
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
        opts.forkFrom.throughSeq <= (source.lastSeq || 0),
        "Invalid branch starting point",
      );
    }
    const id = uid("conversation");
    return this.s.tx(() => {
      const shared = this.workspaces.ensureShared(project);
      const workspace =
        opts.workspaceMode === "isolated"
          ? undefined
          : shared;
      const conversation = this.s.put(
        "conversation",
        {
          title:
            opts.title ||
            (source ? `分支 · ${source.title}` : parent ? "新建子对话" : "新对话"),
          kind: "work",
          named: !!opts.title,
          projectId: project.id,
          workspaceMode: opts.workspaceMode,
          workspaceId: workspace?.id,
          parentId: opts.parentId,
          visibility: "private",
          permission: defaultPermission,
          archived: false,
          pinned: false,
          lastSeq: 0,
          read: 0,
          preview: "",
          activity: Date.now(),
          historyRevision: 0,
          agentRevision: 0,
          ...(opts.backend ? { backend: opts.backend } : {}),
          ...(opts.forkFrom ? { forkFrom: opts.forkFrom } : {}),
          by,
        },
        id,
      );
      if (opts.workspaceMode === "isolated") {
        const isolated = this.workspaces.createIsolated(
          project,
          { type: "conversation", id },
          shared,
        );
        this.s.patchQuiet(id, { workspaceId: isolated.id });
      }
      if (source) {
        const seed = this.s.put(
          "conversationSeed",
          {
            conversationId: id,
            sourceConversationId: source.id,
            throughSeq: opts.forkFrom!.throughSeq,
            summary: forkSummary(
              this.s,
              source.id,
              opts.forkFrom!.throughSeq,
            ),
            sourceTitle: source.title,
          },
          "seed_" + id,
        );
        this.s.patchQuiet(id, { seedId: seed.id });
      }
      return this.s.need(id, "conversation");
    });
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
      !(id === "main" && changes.archived),
      "The main conversation cannot be archived",
    );
    const switchedModel =
      ("backend" in changes && changes.backend !== conversation.backend) ||
      ("model" in changes && changes.model !== conversation.model);
    const updated = this.s.patch(
      id,
      {
        ...changes,
        ...(switchedModel ? { contextUsage: null } : {}),
        ...(keys.some((key) => agentFields.includes(key))
          ? { agentRevision: (conversation.agentRevision ?? 0) + 1 }
          : {}),
        ...(changes.title ? { named: true, titleSource: null } : {}),
      },
      expectedRevision,
    );
    if (updated.archived || switchedModel) invalidateSessions(this.s, id);
    return updated;
  }

  remove(id: string, rev?: number) {
    const conversation = this.s.need(id, "conversation");
    ensure(id !== "main", "This conversation cannot be deleted", 409);
    ensure(!rev || rev === conversation.revision, "Item changed", 409);
    ensure(
      !this.s
        .all("task", id)
        .some((task) => !isTerminalTaskStatus(String(task.status))) &&
        !this.s
          .all("run", id)
          .some((run) => ["queued", "running"].includes(String(run.status))) &&
        !this.s
          .all("approval", id)
          .some((approval) => approval.status === "pending") &&
        !this.s
          .all("operation", id)
          .some((operation) => operation.status === "running") &&
        ![...this.s.queue(), ...this.s.queue("running")].some(
          (message) => message.conversationId === id,
        ),
      "There are unfinished tasks, approvals, operations or messages",
      409,
    );
    const files = this.s.all("file", id);
    const taskIds = this.s.all("task", id).map((task) => task.id);
    const runIds = this.s.all("run", id).map((run) => run.id);
    this.s.tx(() => {
      for (const row of this.s.all("conversation")) {
        if (row.parentId === id) this.s.patch(row.id, { parentId: null });
      }
      if (conversation.workspaceId && conversation.workspaceMode === "isolated")
        this.workspaces.release(conversation.workspaceId);
      invalidateSessions(this.s, id);
      this.s.db.prepare("DELETE FROM messages WHERE conversation=?").run(id);
      this.s.db.prepare("DELETE FROM items WHERE conversation=?").run(id);
      this.s.emit("conversation.deleted", id, id);
    });
    this.memory.removeConversation(id);
    for (const taskId of taskIds)
      finalizeOwnerWorkspaces(this, { type: "task", id: taskId });
    for (const runId of runIds)
      finalizeOwnerWorkspaces(this, { type: "run", id: runId });
    for (const file of files) rmSync(this.path(file.id), { force: true });
  }

  seed(id: string): Item | undefined {
    const conversation = this.s.get(id);
    return conversation?.seedId
      ? this.s.get(String(conversation.seedId))
      : undefined;
  }

  workspace(id: string): WorkspaceRef {
    const conversation = this.s.need(id, "conversation");
    ensure(conversation.workspaceId, "Conversation has no workspace", 403);
    return this.workspaces.require(String(conversation.workspaceId));
  }

  path(id: string) {
    return join(this.s.home, "artifacts", id);
  }

  file(conversationId: string, name: string, bytes: Buffer, generated = false) {
    this.s.need(conversationId, "conversation");
    ensure(
      bytes.length <= 20 * 1024 * 1024,
      "A single attachment cannot exceed 20 MiB",
    );
    const id = uid("file");
    writeFileSync(this.path(id), bytes, { mode: 0o600, flag: "wx" });
    return this.s.put(
      "file",
      {
        conversationId,
        title:
          basename(name)
            .replace(/[\x00-\x1f]/g, "")
            .slice(0, 128) || "附件",
        size: bytes.length,
        generated,
      },
      id,
    );
  }

  copyFile(id: string, from: string, to: string) {
    const file = this.s.need(id, "file");
    ensure(
      file.conversationId === from,
      "Attachment does not belong to this conversation",
      403,
    );
    return this.file(
      to,
      file.title,
      readFileSync(this.path(id)),
      file.generated,
    ).id;
  }

  readFile(id: string, conversationId: string) {
    const file = this.s.need(id, "file");
    ensure(
      file.conversationId === conversationId,
      "File does not belong to this conversation",
      403,
    );
    ensure(
      file.size <= 2 * 1024 * 1024,
      "File is too large; split it into parts first",
    );
    return readFileSync(this.path(id), "utf8");
  }

  send(
    id: string,
    input: unknown,
    source = "web",
    origin?: { cause: string; correlationId?: string; agent?: string },
  ) {
    const body = postMessage.parse(input);
    return this.s.once("msg:" + id + ":" + body.clientMessageId, body, () => {
      const conversation = this.s.need(id, "conversation");
      ensure(!conversation.archived, "Restore the archived conversation first", 409);
      ensure(
        body.historyRevision === undefined ||
          body.historyRevision === (conversation.historyRevision || 0),
        "Conversation was rewound; check the context before sending",
        409,
      );
      const quote = body.replyTo ? this.s.msg(body.replyTo) : null;
      ensure(
        !quote || quote.conversationId === id,
        "Quote does not belong to this conversation",
      );
      for (const file of body.attachmentIds)
        ensure(
          this.s.need(file, "file").conversationId === id,
          "Attachment does not belong to this conversation",
        );
      const message = this.s.add(
        id,
        "user",
        body.text,
        {
          files: body.attachmentIds,
          replyTo: body.replyTo,
          clientMessageId: body.clientMessageId,
          ...origin,
        },
        source,
        "queued",
      );
      return {
        messageId: message.id,
        seq: message.seq,
        conversationId: id,
        eventCursor: this.s.cursor(),
      };
    });
  }

  reference = reference;
  context = context;
  rewind = rewind;
  trimHistory = trimHistory;
}

export type { Message };
