import type { Item, Message } from "../contracts/index.ts";
import { invalidateSessions } from "../runtimes/session.ts";
import { type Store } from "../storage/index.ts";

export interface ConversationHistoryPort {
  busy(conversationId: string): boolean;
  deleteAfter(conversationId: string, through: number): Set<string>;
}

export function conversationHistoryPort(s: Store): ConversationHistoryPort {
  return {
    busy(conversationId) {
      const pending = s.db
        .prepare(
          "SELECT 1 FROM messages WHERE conversation=? AND status IN ('queued','running') LIMIT 1",
        )
        .get(conversationId);
      if (pending) return true;
      const activeItem = s.db
        .prepare(
          `SELECT 1 FROM items WHERE conversation=? AND (
            (kind='compaction' AND json_extract(payload,'$.status') IN ('queued','running'))
            OR (kind='approval' AND json_extract(payload,'$.status')='pending')
          ) LIMIT 1`,
        )
        .get(conversationId);
      return !!activeItem;
    },
    deleteAfter(conversationId, through) {
      const rows = s.db
        .prepare(
          "DELETE FROM messages WHERE conversation=? AND seq>? RETURNING id",
        )
        .all(conversationId, through);
      return new Set(
        rows.map((row) =>
          row && typeof row === "object" && "id" in row ? String(row.id) : "",
        ),
      );
    },
  };
}

type TaskOrigin = Record<string, unknown>;

export function taskMessageId(task: Item): string | undefined {
  const origin = task.origin;
  if (!origin || typeof origin !== "object") return;
  if ("messageId" in origin && typeof origin.messageId === "string")
    return origin.messageId;
}

/** Conversation-domain history trim used by rewind; keeps raw SQL out of context. */
export function trimHistory(
  s: Store,
  conversation: Item,
  through: number,
  anchor: Message,
  historyRevision: number,
  port = conversationHistoryPort(s),
) {
  const id = conversation.id;
  const removed = port.deleteAfter(id, through);
  invalidateSessions(s, id);
  for (const task of s.all("task", id)) {
    const messageId = taskMessageId(task);
    if (!messageId || !removed.has(messageId)) continue;
    const origin: TaskOrigin =
      task.origin && typeof task.origin === "object" ? { ...task.origin } : {};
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
    contextUsage: null,
    ...(removed.has(conversation.titleSource)
      ? { title: "新对话", named: false, titleSource: null }
      : {}),
  });
  s.emit("message.rewound", id, anchor.id);
  return removed;
}
