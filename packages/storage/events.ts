import type { Store } from "./index.ts";
import type { ServerEvent } from "../contracts/events.ts";

export function eventsSince(
  store: Store,
  after: number,
  limit = 201,
): ServerEvent[] {
  return store.db
    .prepare(
      "SELECT id,at,type,conversation,ref FROM events WHERE id>? ORDER BY id LIMIT ?",
    )
    .all(after, limit)
    .map((raw) => {
      const row = raw as {
        id: number;
        at: number;
        type: string;
        conversation: string;
        ref: string;
      };
      return {
        id: Number(row.id),
        at: Number(row.at),
        type: String(row.type),
        conversationId: String(row.conversation),
        ref: String(row.ref),
      };
    });
}
