import type { Message } from "../contracts/index.ts";
import type { Store } from "../storage/index.ts";

/** Conversation-domain projection used when a memory retracts its source turn. */
export interface MemoryConversationProjection {
  retract(sourceMessageId: string): void;
}

export function storeConversationProjection(
  store: Store,
): MemoryConversationProjection {
  return {
    retract(sourceMessageId) {
      const ids = new Set([sourceMessageId]);
      const source = store.findMessage(sourceMessageId);
      if (source) {
        for (const row of store.messages(
          source.conversationId,
          Number.MAX_SAFE_INTEGER,
          Number.MAX_SAFE_INTEGER,
        ))
          if (row.role !== "user" && row.meta.replyTo === sourceMessageId)
            ids.add(row.id);
      }
      for (const id of ids) {
        const row = store.findMessage(id);
        if (row) store.updateMessage(id, row.status, { suppressed: true });
      }
      for (const conversation of store.all("conversation", undefined, -1)) {
        const compact = conversation.compact;
        if (!Array.isArray(compact)) continue;
        const rows = compact.filter(
          (row: unknown): row is Message =>
            !!row &&
            typeof row === "object" &&
            "id" in row &&
            typeof row.id === "string",
        );
        if (rows.some((row) => ids.has(row.id)))
          store.patch(conversation.id, {
            compact: rows.filter((row) => !ids.has(row.id)),
          });
      }
    },
  };
}
