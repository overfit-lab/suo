import type { Store } from "../storage/index.ts";
import { entryChars, type Files } from "./files.ts";

// A restart between writing the files and committing the deletion resumes
// at the first missing part. Retain the original until every part verifies.
export function migrate(store: Store, files: Files) {
  for (const row of store.all("memory")) {
    const chars = [...row.title.trim()];
    let complete = !!chars.length;
    for (let i = 0; i < chars.length; i += entryChars) {
      const body = chars
        .slice(i, i + entryChars)
        .join("")
        .trim();
      if (!body) continue;
      const id = i ? `${row.id}_${i / entryChars + 1}` : row.id;
      const entry =
        files.entries.get(id) ??
        files.write(
          {
            key: id,
            id,
            generated_key: true,
            scope: "chat",
            chat: row.chat,
            source: row.chat,
            source_message_id:
              store.get(row.source || "")?.messageId ?? row.source,
            updated: row.updated / 1000,
            recorded_at: row.created / 1000,
            status: row.status,
            visibility: "private",
            revision: row.revision,
          },
          body,
        );
      if (files.read(entry).body !== body) complete = false;
    }
    if (complete) store.del(row.id);
  }
}
