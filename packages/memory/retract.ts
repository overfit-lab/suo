import type { Store } from "../storage/index.ts";
import type { Message } from "../contracts/index.ts";

export function retract(s: Store, source: string) {
  const ids = new Set([source]);
  for (const row of s.db
    .prepare(
      `SELECT id FROM messages WHERE role!='user' AND json_extract(meta,'$.replyTo')=?`,
    )
    .all(source))
    ids.add(String(row.id));
  for (const id of ids) {
    const m = s.findMessage(id);
    if (m) s.updateMessage(id, m.status, { suppressed: true });
  }
  for (const conversation of s.all("conversation", undefined, -1)) {
    const rows: Message[] = conversation.compact || [];
    if (rows.some((message) => ids.has(message.id)))
      s.patch(conversation.id, {
        compact: rows.filter((message) => !ids.has(message.id)),
      });
  }
}
