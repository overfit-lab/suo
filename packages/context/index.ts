import { messageProject } from "../context/projectScope.ts";
import { canChooseProject, defaultProjectId } from "../contracts/project.ts";
import { invalidateSessions } from "../runtimes/session.ts";
import { createCopy } from "../tasks/copy.ts";
import { chatWorkspace } from "../permissions/projects.ts";
import { permissionValues } from "../contracts/permissions.ts";
import type { Memory } from "../memory/index.ts";
import { reference, context, short } from "./assembly.ts";
import { rewind, trimHistory } from "./history.ts";
import {
  createChat,
  postMessage,
  type Item,
  type Message,
} from "../contracts/index.ts";
import { Store, ensure, uid } from "../storage/index.ts";
import { readFileSync, writeFileSync, rmSync } from "node:fs";
import { join, basename } from "node:path";
import { z } from "zod";

export function sanitize(row: Item): Item {
  const {
    savedCopies,
    snapshot,
    program,
    test,
    check,
    examples,
    sharedToolsGrant,
    config,
    ...publicFields
  } = row;
  return {
    ...publicFields,
    ...(row.kind === "skill"
      ? {
          executionGranted: !!sharedToolsGrant && sharedToolsGrant === row.hash,
        }
      : {}),
  };
}
const chatChanges = z
  .object({
    title: z.string().trim().min(1).max(120),
    pinned: z.boolean(),
    archived: z.boolean(),
    backend: z.string().max(180),
    model: z.string().min(1).max(300).nullable(),
    effort: z.string().min(1).max(100).nullable(),
    permission: z.string().min(1).max(180).nullable(),
    expectedRevision: z.number(),
    expectedAgentRevision: z.number().int().nonnegative(),
  })
  .partial()
  .strict();
export class Chats {
  s: Store;
  memory: Memory;
  constructor(store: Store, memory: Memory) {
    this.memory = memory;
    this.s = store;
  }
  new(input: unknown, by = "owner") {
    const opts = createChat.parse(input);
    const {
      relation,
      mode,
      title,
      parentId,
      sourceConversationId,
      throughSeq,
      backend,
    } = opts;
    ensure(!!parentId === (relation === "sub"), "Specify the correct parent chat");
    const parent = parentId ? this.s.need(parentId, "chat") : undefined;
    if (parent) {
      ensure(
        !parent.archived && !parent.parentId,
        "Sub-chats can only be opened from an available top-level chat",
      );
    }
    let projectId = opts.work_in ?? parent?.projectId ?? defaultProjectId;
    let snapshot: Message[] = [];
    if (mode === "fork") {
      ensure(sourceConversationId && throughSeq, "Choose a branch starting point");
      const source = this.s.need(sourceConversationId, "chat");
      projectId = opts.work_in ?? source.projectId;
      ensure(throughSeq <= source.lastSeq, "Invalid branch starting point");
      snapshot = this.s
        .messages(source.id, throughSeq + 1, 24)
        .filter((row) => row.status === "done" && !row.meta.suppressed)
        .map((m) => ({ ...m, text: short(m.text), meta: {} }));
    } else ensure(!sourceConversationId && !throughSeq, "A blank chat cannot include history");
    ensure(this.s.need(projectId, "project").binding, "Select a connected project");
    return this.s.tx(() => {
      const chat = this.s.put("chat", {
        title: title || "新聊天",
        named: !!title,
        type: relation,
        mode,
        parentId,
        projectId,
        ...(backend ? { backend } : {}),
        sourceConversationId,
        throughSeq,
        snapshot,
        by,
      });
      if (opts.workspace === "new")
        createCopy(this.s, chat, chatWorkspace(this.s, chat.id));
      if (opts.prompt)
        this.send(
          chat.id,
          { text: opts.prompt, clientMessageId: uid() },
          by === "owner" ? "web" : "delegate",
        );
      return this.s.need(chat.id);
    });
  }
  chooseProject(id: string, input: unknown) {
    const { projectId, workspace, expectedRevision } = z
      .strictObject({
        projectId: z.string().min(1),
        workspace: z.enum(["new", "share"]),
        expectedRevision: z.number().int().optional(),
      })
      .parse(input);
    return this.s.tx(() => {
      const chat = this.s.need(id, "chat");
      ensure(canChooseProject(chat), "Choose a project in a new chat", 409);
      const project = this.s.need(projectId, "project");
      ensure(project.binding, "Connect a project first", 409);
      ensure(
        workspace === "share" || project.projectKind === "folder",
        "Select a local directory to create an isolated copy",
      );
      const copies = { ...chat.savedCopies };
      if (chat.copy) copies[chat.copy.source.binding] = chat.copy;
      const copy = workspace === "new" ? copies[project.binding] : undefined;
      if (copy) delete copies[project.binding];
      const updated = this.s.patch(
        id,
        {
          projectId,
          copy,
          savedCopies: Object.keys(copies).length ? copies : undefined,
        },
        expectedRevision,
      );
      if (workspace === "new" && !copy)
        return createCopy(this.s, updated, chatWorkspace(this.s, id));
      return updated;
    });
  }
  change(id: string, patch: unknown) {
    const chat = this.s.need(id, "chat");
    const { expectedRevision, expectedAgentRevision, ...changes } =
      chatChanges.parse(patch);
    const agentFields = ["backend", "model", "effort", "permission"];
    const keys = Object.keys(changes);
    if (expectedAgentRevision !== undefined) {
      ensure(
        keys.every((key) => agentFields.includes(key)),
        "Update assistant settings separately",
      );
      ensure(
        expectedAgentRevision === (chat.agentRevision ?? 0),
        "Assistant settings updated; refresh and try again",
        409,
      );
    }
    if ("backend" in changes && changes.backend !== chat.backend) {
      changes.model ??= null;
      changes.effort ??= null;
    }
    if (changes.permission)
      ensure(
        permissionValues.includes(changes.permission),
        "Choose an available permission mode",
      );
    if ("model" in changes && changes.model !== chat.model)
      changes.effort ??= null;
    ensure(!(id === "main" && changes.archived), "The main chat cannot be archived");
    const switchedModel =
      ("backend" in changes && changes.backend !== chat.backend) ||
      ("model" in changes && changes.model !== chat.model);
    const updated = this.s.patch(
      id,
      {
        ...changes,
        ...(switchedModel ? { contextUsage: null } : {}),
        ...(keys.some((key) => agentFields.includes(key))
          ? { agentRevision: (chat.agentRevision ?? 0) + 1 }
          : {}),
        ...(changes.title ? { named: true, titleSource: null } : {}),
      },
      expectedRevision,
    );
    if (updated.archived) invalidateSessions(this.s, id);
    if (
      chat.delegatedTask &&
      ("backend" in changes || "model" in changes || "effort" in changes)
    ) {
      const linked = this.s.get(chat.delegatedTask);
      if (linked?.kind === "task") {
        this.s.patch(linked.id, {
          ...(updated.backend !== undefined ? { backend: updated.backend } : {}),
          model: updated.model ?? undefined,
          effort: updated.effort ?? undefined,
        });
      }
    }
    return updated;
  }
  remove(id: string, rev?: number) {
    const c = this.s.need(id, "chat");
    ensure(id !== "main", "This chat cannot be deleted", 409);

    ensure(!rev || rev === c.revision, "Item changed", 409);
    ensure(
      !this.s
        .all("task", id)
        .some(
          (t) => !["completed", "failed", "cancelled"].includes(t.status),
        ) &&
        !this.s.all("approval", id).some((a) => a.status === "pending") &&
        !this.s
          .all("operation", id)
          .some((operation) => operation.status === "running") &&
        ![...this.s.queue(), ...this.s.queue("running")].some(
          (m) => m.chat === id,
        ),
      "There are unfinished tasks, approvals, operations or messages",
      409,
    );
    ensure(
      !this.s
        .all("task")
        .some((row) => row.targetChat === id && row.status === "running") &&
        !this.s.all("execution", id).some((row) => row.status === "running"),
      "Stop running tasks first",
      409,
    );
    const files = this.s.all("file", id);
    this.s.tx(() => {
      for (const row of this.s.all("chat")) {
        if (row.parentId === id)
          this.s.patch(row.id, { parentId: null, type: "new" });
        if (row.sourceConversationId === id)
          this.s.patch(row.id, {
            snapshot: [],
            sourceConversationId: null,
            throughSeq: null,
            mode: "fresh",
          });
      }
      this.s.db.prepare("DELETE FROM messages WHERE chat=?").run(id);
      this.s.db
        .prepare(
          "DELETE FROM items WHERE kind IN ('rule','ruleVersion') AND json_extract(payload,'$.spec.scope.conversationId')=?",
        )
        .run(id);
      invalidateSessions(this.s, id);
      this.s.db.prepare("DELETE FROM items WHERE chat=?").run(id);
      this.s.del(id);
    });
    this.memory.removeChat(id);
    for (const file of files) rmSync(this.path(file.id), { force: true });
  }
  path(id: string) {
    return join(this.s.home, "artifacts", id);
  }
  file(chat: string, name: string, bytes: Buffer, generated = false) {
    this.s.need(chat, "chat");
    ensure(bytes.length <= 20 * 1024 * 1024, "A single attachment cannot exceed 20 MiB");
    const id = uid("file");
    writeFileSync(this.path(id), bytes, { mode: 0o600, flag: "wx" });
    return this.s.put(
      "file",
      {
        chat,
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
    ensure(file.chat === from, "Attachment does not belong to this chat", 403);
    return this.file(
      to,
      file.title,
      readFileSync(this.path(id)),
      file.generated,
    ).id;
  }
  readFile(id: string, chat: string) {
    const file = this.s.need(id, "file");
    ensure(file.chat === chat, "File does not belong to this chat", 403);
    ensure(file.size <= 2 * 1024 * 1024, "File is too large; split it into parts first");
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
      const chat = this.s.need(id, "chat");
      ensure(!chat.archived, "Restore the archived chat first", 409);
      ensure(
        body.historyRevision === undefined ||
          body.historyRevision === (chat.historyRevision || 0),
        "Chat was rewound; check the context before sending",
        409,
      );
      const selection = messageProject(this.s, chat, source, body.projectId);
      const quote = body.replyTo ? this.s.msg(body.replyTo) : null;
      ensure(!quote || quote.chat === id, "Quote does not belong to this chat");
      for (const file of body.attachmentIds)
        ensure(this.s.need(file, "file").chat === id, "Attachment does not belong to this chat");
      const m = this.s.add(
        id,
        "user",
        body.text,
        {
          files: body.attachmentIds,
          replyTo: body.replyTo,
          clientMessageId: body.clientMessageId,
          waitForTurn: body.mode === "queue",
          ...selection,
          ...origin,
        },
        source,
        "queued",
      );
      return {
        messageId: m.id,
        seq: m.seq,
        chat: id,
        eventCursor: this.s.cursor(),
      };
    });
  }
  reference = reference;
  context = context;
  rewind = rewind;
  trimHistory = trimHistory;
}
