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
            topicHint:
              body.mode === "retry" && s.get(anchor.meta.topic || "")
                ? anchor.meta.topic
                : undefined,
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
    .prepare(
      "DELETE FROM messages WHERE chat=? AND seq>? RETURNING id, json_extract(meta,'$.topic') AS topic",
    )
    .all(id, through);
  const removed = new Set(suffix.map((row) => String(row.id)));
  invalidateSessions(s, id);
  const affectedTopics = new Set(suffix.map((row) => row.topic));
  const links = new Set<string>();
  for (const kind of ["task", "commitment"]) {
    for (const item of s.all(kind, id)) {
      if (item.topic) links.add(item.topic);
      if (kind === "task" && removed.has(item.source))
        s.patch(item.id, { source: null });
    }
  }
  const last = s.messages(id, undefined, 1)[0];
  let focus = chat.fixed
    ? chat.focus
    : anchor.role === "assistant"
      ? anchor.meta.topic
      : anchor.meta.focusBefore;
  for (const topic of s.all("topic", id)) {
    const decisions = (topic.decisions || []).filter(
      (row: Item) => !removed.has(row.source),
    );
    const changed = decisions.length !== (topic.decisions?.length || 0);
    if (
      topic.automatic &&
      affectedTopics.has(topic.id) &&
      !decisions.length &&
      topic.id !== focus &&
      (!topic.source || removed.has(topic.source)) &&
      !links.has(topic.id) &&
      !s.messages(id, undefined, 1, topic.id).length
    ) {
      s.del(topic.id);
    } else if (changed || removed.has(topic.source)) {
      s.patch(topic.id, {
        decisions,
        source: decisions.at(-1)?.source,
        checkpoint: decisions
          .slice(-8)
          .map((row: Item) => row.text)
          .join("\n\n"),
      });
    }
  }
  if (!s.get(focus || "")) focus = null;
  s.patch(id, {
    lastSeq: through,
    historyRevision,
    read: Math.min(through, chat.read || 0),
    preview: last?.text.slice(0, 96) || "",
    activity: Date.now(),
    focus: focus ?? null,
    focusRevision: (chat.focusRevision || 0) + 1,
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
