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
      const source = store.findMessage(sourceMessageId);
      if (!source) return;
      store.updateMessage(source.id, source.status, { suppressed: true });
      const replies = store.db
        .prepare(
          `SELECT id, status FROM messages
           WHERE conversation=? AND role!='user' AND json_extract(meta,'$.replyTo')=?`,
        )
        .all(source.conversationId, sourceMessageId) as Array<{
        id: string;
        status: string;
      }>;
      for (const reply of replies) {
        store.updateMessage(reply.id, reply.status, { suppressed: true });
      }
    },
  };
}
