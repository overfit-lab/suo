import { rewindFiles } from "../policy/snapshots.ts";
import type { Conversations } from "../conversations/index.ts";
import { invalidateSessions } from "../runtimes/session.ts";
import {
  isUserSource,
  rewindMessage,
  type Item,
  type Message,
} from "../contracts/index.ts";
import { ensure, uid } from "../storage/index.ts";

type TaskOrigin = Record<string, unknown>;

function taskMessageId(task: Item): string | undefined {
  const origin = task.origin;
  if (!origin || typeof origin !== "object") return;
  if ("messageId" in origin && typeof origin.messageId === "string")
    return origin.messageId;
}

export function rewind(this: Conversations, id: string, input: unknown) {
  const body = rewindMessage.parse(input);
  const s = this.s;
  return s.once("rewind:" + id + ":" + body.clientMessageId, body, () => {
    const conversation = s.need(id, "conversation");
    ensure(!conversation.archived, "无法修改只读对话", 409);
    ensure(
      s.messages(id, undefined, 1)[0]?.id === body.lastMessageId,
      "对话中有新消息，请核对后再试",
      409,
    );
    ensure(
      !s.db
        .prepare(
          "SELECT 1 FROM messages WHERE conversation=? AND status IN ('queued','running') LIMIT 1",
        )
        .get(id) &&
        !s.all("approval", id).some((row) => row.status === "pending"),
      "请先处理正在回复、排队或等待审批的消息",
      409,
    );
    const selected = s.msg(body.messageId);
    ensure(selected.conversationId === id, "消息不属于当前对话");
    const anchor =
      body.mode === "retry" ? s.msg(selected.meta.replyTo || "") : selected;
    const keepAnswer = body.mode === "rewind" && anchor.role === "assistant";
    ensure(
      keepAnswer ||
        (anchor.conversationId === id &&
          anchor.role === "user" &&
          isUserSource(anchor.source) &&
          !anchor.meta.suppressed),
      "只能修改自己的消息",
    );
    if (body.mode === "retry")
      ensure(
        selected.role !== "user" && selected.seq > anchor.seq,
        "请选择助手的回复",
      );
    const through = anchor.seq - (keepAnswer ? 0 : 1);
    ensure(through < conversation.lastSeq, "已在对话末尾");
    ensure(
      !s
        .all("task", id)
        .some((task) => {
          const messageId = taskMessageId(task);
          return (
            messageId &&
            ["queued", "running"].includes(task.status) &&
            s.msg(messageId).conversationId === id &&
            s.msg(messageId).seq > through
          );
        }),
      "请先处理将回退的消息所委派的任务",
      409,
    );
    const historyRevision = (conversation.historyRevision || 0) + 1;
    const removed = this.trimHistory(
      conversation,
      through,
      anchor,
      historyRevision,
    );
    const replacement =
      body.mode === "rewind"
        ? null
        : this.send(id, {
            clientMessageId: uid(),
            text: body.mode === "edit" ? body.text : anchor.text,
            attachmentIds: anchor.meta.files,
            replyTo: anchor.meta.replyTo,
          });
    rewindFiles(s, id, removed);
    return {
      historyRevision,
      through,
      messageId: replacement?.messageId,
    };
  });
}

export function trimHistory(
  this: Conversations,
  conversation: Item,
  through: number,
  anchor: Message,
  historyRevision: number,
) {
  const s = this.s;
  const id = conversation.id;
  const suffix = s.db
    .prepare("DELETE FROM messages WHERE conversation=? AND seq>? RETURNING id")
    .all(id, through);
  const removed = new Set(suffix.map((row) => String((row as { id: unknown }).id)));
  invalidateSessions(s, id);
  for (const task of s.all("task", id)) {
    const messageId = taskMessageId(task);
    if (!messageId || !removed.has(messageId)) continue;
    const origin: TaskOrigin =
      task.origin && typeof task.origin === "object"
        ? { ...(task.origin as TaskOrigin) }
        : {};
    origin.messageId = null;
    s.patch(task.id, { origin });
  }
  const last = s.messages(id, undefined, 1)[0];
  s.patch(id, {
    lastSeq: through,
    historyRevision,
    read: Math.min(through, conversation.read || 0),
    preview: last?.text.slice(0, 96) || "",
    activity: Date.now(),
    ...(conversation.compactThrough > through
      ? { compact: [], compactThrough: 0 }
      : {}),
    ...(removed.has(conversation.titleSource)
      ? { title: "新对话", named: false, titleSource: null }
      : {}),
  });
  s.emit("message.rewound", id, anchor.id);
  return removed;
}
