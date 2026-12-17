import type { Store } from "../storage/index.ts";
import type { Item, Message } from "../contracts/index.ts";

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
  for (const chat of s.all("chat", undefined, -1)) {
    for (const field of ["compact", "snapshot"]) {
      const rows: Message[] = chat[field] || [];
      if (rows.some((m) => ids.has(m.id)))
        s.patch(chat.id, { [field]: rows.filter((m) => !ids.has(m.id)) });
    }
  }
  for (const topic of s.all("topic", undefined, -1)) {
    const decisions: Item[] = (topic.decisions || []).filter(
      (d: Item) => !ids.has(d.source),
    );
    if (
      ids.has(topic.source) ||
      decisions.length !== (topic.decisions || []).length
    )
      s.patch(topic.id, {
        decisions,
        source: decisions.at(-1)?.source,
        checkpoint: decisions
          .slice(-8)
          .map((d) => d.text)
          .join("\n\n"),
      });
  }
}
