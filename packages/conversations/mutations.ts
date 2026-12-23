import { contextLimits } from "../context/limits.ts";
import type { Item, Message } from "../contracts/index.ts";
import { invalidateSessions } from "../runtimes/session.ts";
import { digest, type Store } from "../storage/index.ts";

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
      return (
        !!pending ||
        s.all("approval", conversationId).some((row) => row.status === "pending")
      );
    },
    deleteAfter(conversationId, through) {
      const rows = s.db
        .prepare(
          "DELETE FROM messages WHERE conversation=? AND seq>? RETURNING id",
        )
        .all(conversationId, through);
      return new Set(
        rows.map((row) =>
          row && typeof row === "object" && "id" in row
            ? String(row.id)
            : "",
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
      task.origin && typeof task.origin === "object"
        ? { ...task.origin }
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

/** Conversation-domain compaction; keeps mutations out of context usage accounting. */
export function compactConversation(s: Store, conversationId: string) {
  const conversation = s.need(conversationId, "conversation");
  const history = s.messages(
    conversationId,
    Number.MAX_SAFE_INTEGER,
    contextLimits.compactWindow,
  );
  const snapshot = history
    .filter((message) => !message.meta.suppressed && message.status === "done")
    .slice(-contextLimits.compactSnapshot)
    .map((message) => ({
      ...message,
      text: message.text.slice(0, contextLimits.compactTextChars),
      meta: {},
    }));
  const recapKey = "recap_" + digest([conversationId, "all"]);
  if (s.get(recapKey)) s.del(recapKey);
  s.patch(conversationId, {
    compact: snapshot,
    compactThrough: conversation.lastSeq || 0,
    contextUsage: null,
  });
  invalidateSessions(s, conversationId);
  return {
    count: snapshot.length,
    message: `已保留 ${snapshot.length} 条近期记录摘要。原文仍可搜索。`,
  };
}
