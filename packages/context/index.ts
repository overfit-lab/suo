import { messageProject } from "../context/projectScope.ts";
import { canChooseProject, defaultProjectId } from "../contracts/project.ts";
import { resolveTopic } from "./topics.ts";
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

    fixed: z.boolean(),
    focus: z.string().nullable(),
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
    ensure(!!parentId === (relation === "sub"), "请指定正确的父聊天");
    const parent = parentId ? this.s.need(parentId, "chat") : undefined;
    if (parent) {
      ensure(
        !parent.archived && !parent.parentId,
        "只能在可用的顶层聊天开子窗口",
      );
    }
    let projectId = opts.work_in ?? parent?.projectId ?? defaultProjectId;
    let snapshot: Message[] = [];
    if (mode === "fork") {
      ensure(sourceConversationId && throughSeq, "请选择分支起点");
      const source = this.s.need(sourceConversationId, "chat");
      projectId = opts.work_in ?? source.projectId;
      ensure(throughSeq <= source.lastSeq, "分支起点无效");
      snapshot = this.s
        .messages(source.id, throughSeq + 1, 24)
        .filter((row) => row.status === "done" && !row.meta.suppressed)
        .map((m) => ({ ...m, text: short(m.text), meta: {} }));
    } else ensure(!sourceConversationId && !throughSeq, "空白聊天不带历史记录");
    ensure(this.s.need(projectId, "project").binding, "请选择已连接的项目");
    return this.s.tx(() => {
      const chat = this.s.put("chat", {
        title: title || "新聊天",
        named: !!title,
        type: relation,
        mode,
        parentId,
        projectId,
        backend: backend || this.s.prefs()["agent.default"],
        sourceConversationId,
        throughSeq,
        snapshot,
        focusRevision: 0,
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
      ensure(canChooseProject(chat), "请在新聊天中选择项目", 409);
      const project = this.s.need(projectId, "project");
      ensure(project.binding, "请先连接项目", 409);
      ensure(
        workspace === "share" || project.projectKind === "folder",
        "请选择本机目录来创建隔离副本",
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
        "请单独更新助手设置",
      );
      ensure(
        expectedAgentRevision === (chat.agentRevision ?? 0),
        "助手设置已更新，请刷新后再试",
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
        "请选择可用的权限模式",
      );
    if ("model" in changes && changes.model !== chat.model)
      changes.effort ??= null;
    ensure(!(id === "main" && changes.archived), "主对话不可归档");
    if (changes.focus)
      ensure(
        this.s.need(changes.focus, "topic").chat === id,
        "话题不属于这个聊天",
      );
    const updated = this.s.patch(
      id,
      {
        ...changes,
        ...(keys.some((key) => agentFields.includes(key))
          ? { agentRevision: (chat.agentRevision ?? 0) + 1 }
          : {}),
        ...(changes.title ? { named: true, titleSource: null } : {}),
        ...("focus" in changes
          ? { focusRevision: chat.focusRevision + 1 }
          : {}),
      },
      expectedRevision,
    );
    if (updated.archived) invalidateSessions(this.s, id);
    return updated;
  }
  remove(id: string, rev?: number) {
    const c = this.s.need(id, "chat");
    ensure(id !== "main", "此聊天不可删除", 409);

    ensure(!rev || rev === c.revision, "记录已变化", 409);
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
      "存在未结束的任务、审批、操作或消息",
      409,
    );
    ensure(
      !this.s
        .all("task")
        .some((row) => row.targetChat === id && row.status === "running") &&
        !this.s.all("execution", id).some((row) => row.status === "running"),
      "请先停止执行中的任务",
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
    ensure(bytes.length <= 20 * 1024 * 1024, "单个附件不能超过 20 MiB");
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
    ensure(file.chat === from, "附件不属于这个聊天", 403);
    return this.file(
      to,
      file.title,
      readFileSync(this.path(id)),
      file.generated,
    ).id;
  }
  readFile(id: string, chat: string) {
    const file = this.s.need(id, "file");
    ensure(file.chat === chat, "文件不属于这个聊天", 403);
    ensure(file.size <= 2 * 1024 * 1024, "文件过大，请先分段");
    return readFileSync(this.path(id), "utf8");
  }
  topic(chat: string, title: string, update: Record<string, any> = {}) {
    const old = this.s.all("topic", chat).find((t) => t.title === title);
    return this.s.put("topic", { chat, title, ...update }, old?.id);
  }
  link(chat: string, messageId: string, topic: string) {
    const m = this.s.msg(messageId);
    ensure(
      m.chat === chat && this.s.need(topic, "topic").chat === chat,
      "无法跨聊天改动话题",
    );
    if (m.meta.topic === topic) return;
    this.s.tx(() => {
      const old = m.meta.topic && this.s.get(m.meta.topic);
      const target = this.s.need(topic, "topic");
      const affected = new Set([messageId]);
      this.s.updateMessage(messageId, m.status, { topic });
      for (const reply of this.s.db
        .prepare(
          `SELECT id,status FROM messages WHERE chat=? AND json_extract(meta,'$.replyTo')=? AND role!='user'`,
        )
        .all(chat, messageId)) {
        this.s.updateMessage(String(reply.id), String(reply.status), { topic });
        affected.add(String(reply.id));
      }
      if (old) {
        const moved = (old.decisions || []).filter(
          (decision: any) => decision.source === messageId,
        );
        const remaining = (old.decisions || []).filter(
          (decision: any) => decision.source !== messageId,
        );
        if (moved.length || old.source === messageId) {
          this.s.patch(old.id, {
            decisions: remaining,
            checkpoint: remaining
              .slice(-8)
              .map((row: any) => row.text)
              .join("\n\n"),
            source: remaining.at(-1)?.source,
          });
          this.s.patch(topic, {
            decisions: [...(target.decisions || []), ...moved],
            checkpoint: [
              target.checkpoint,
              ...moved.map((row: any) => row.text),
            ]
              .filter(Boolean)
              .join("\n\n"),
          });
        }
      }
      for (const kind of ["task"])
        for (const row of this.s.all(kind, chat))
          if (affected.has(row.source)) this.s.patch(row.id, { topic });
      const current = this.s.need(chat, "chat");
      if (current.compact)
        this.s.patch(chat, {
          compact: current.compact.map((row: Message) =>
            affected.has(row.id) ? { ...row, meta: { topic } } : row,
          ),
        });
      this.s.put("topicCorrection", {
        chat,
        messageId,
        topic,
        previous: m.meta.topic,
      });
    });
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
      ensure(!chat.archived, "请先恢复已归档的聊天", 409);
      ensure(
        body.historyRevision === undefined ||
          body.historyRevision === (chat.historyRevision || 0),
        "聊天已回退，请核对上下文后再发送",
        409,
      );
      const selection = messageProject(this.s, chat, source, body.projectId);
      const quote = body.replyTo ? this.s.msg(body.replyTo) : null;
      ensure(!quote || quote.chat === id, "引用不属于此聊天");
      for (const file of body.attachmentIds)
        ensure(this.s.need(file, "file").chat === id, "附件不属于这个聊天");
      const { topic, candidates, separate } = resolveTopic(
        this,
        chat,
        body,
        quote,
        source,
      );
      if (
        topic &&
        !quote &&
        topic !== chat.focus &&
        source !== "automation" &&
        (body.focusRevision === undefined ||
          chat.focusRevision === body.focusRevision)
      )
        this.change(id, { focus: topic });
      const m = this.s.add(
        id,
        "user",
        body.text,
        {
          topic,
          candidates:
            candidates.length > 1 ? candidates.map((row) => row.id) : undefined,
          separate,
          files: body.attachmentIds,
          replyTo: body.replyTo,
          clientMessageId: body.clientMessageId,
          waitForTurn: body.mode === "queue",
          ...selection,
          ...origin,
          focusBefore: chat.focus ?? null,
          focusRevision: chat.focusRevision,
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
