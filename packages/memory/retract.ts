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
    },
  };
}
