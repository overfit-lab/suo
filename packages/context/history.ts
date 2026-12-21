import { rewindFiles } from "../permissions/snapshots.ts";
import type { Chats } from "./index.ts";
import { invalidateSessions } from "../runtimes/session.ts";
import {
  isUserSource,
  rewindMessage,
  type Item,
  type Message,
} from "../contracts/index.ts";
import { ensure, uid } from "../storage/index.ts";
export function rewind(this: Chats, id: string, input: unknown) {
  const body = rewindMessage.parse(input);
  const s = this.s;
  return s.once("rewind:" + id + ":" + body.clientMessageId, body, () => {
    const chat = s.need(id, "chat");
    ensure(!chat.archived, "无法修改只读聊天", 409);
    ensure(
      s.messages(id, undefined, 1)[0]?.id === body.lastMessageId,
      "聊天中有新消息，请核对后再试",
      409,
    );
    ensure(
      !s.db
        .prepare(
          "SELECT 1 FROM messages WHERE chat=? AND status IN ('queued','running') LIMIT 1",
        )
        .get(id) &&
        !s.all("approval", id).some((row) => row.status === "pending"),
      "请先处理正在回复、排队或等待审批的消息",
      409,
    );
    const selected = s.msg(body.messageId);
    ensure(selected.chat === id, "消息不属于当前聊天");
    const anchor =
      body.mode === "retry" ? s.msg(selected.meta.replyTo || "") : selected;
    const keepAnswer = body.mode === "rewind" && anchor.role === "assistant";
    ensure(
      keepAnswer ||
        (anchor.chat === id &&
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
    ensure(through < chat.lastSeq, "已在聊天末尾");
    ensure(
      !s
        .all("task", id)
        .some(
          (t) =>
            t.source &&
            ["queued", "running"].includes(t.status) &&
            s.msg(t.source).chat === id &&
            s.msg(t.source).seq > through,
        ),
      "请先处理将回退的消息所委派的任务",
      409,
    );
    const historyRevision = (chat.historyRevision || 0) + 1;
    const removed = this.trimHistory(chat, through, anchor, historyRevision);
    // Enqueue inside the same transaction. An invalid edit must leave the original turn intact.
    const replacement =
      body.mode === "rewind"
        ? null
        : this.send(id, {
            clientMessageId: uid(),
            text: body.mode === "edit" ? body.text : anchor.text,
            attachmentIds: anchor.meta.files,
            projectId: anchor.meta.projectId,
            replyTo: anchor.meta.replyTo,
          });
    rewindFiles(s, id, removed);
    return { historyRevision, through, messageId: replacement?.messageId };
  });
}
export function trimHistory(
  this: Chats,
  chat: Item,
  through: number,
  anchor: Message,
  historyRevision: number,
) {
  const s = this.s,
    id = chat.id;
  const suffix = s.db
    .prepare("DELETE FROM messages WHERE chat=? AND seq>? RETURNING id")
    .all(id, through);
  const removed = new Set(suffix.map((row) => String(row.id)));
  invalidateSessions(s, id);
  for (const item of s.all("task", id)) {
    if (removed.has(item.source)) s.patch(item.id, { source: null });
  }
  const last = s.messages(id, undefined, 1)[0];
  s.patch(id, {
    lastSeq: through,
    historyRevision,
    read: Math.min(through, chat.read || 0),
    preview: last?.text.slice(0, 96) || "",
    activity: Date.now(),
    ...(chat.compactThrough > through
      ? { compact: [], compactThrough: 0 }
      : {}),
    ...(removed.has(chat.titleSource)
      ? { title: "新聊天", named: false, titleSource: null }
      : {}),
  });
  s.emit("message.rewound", id, anchor.id);
  return removed;
}
