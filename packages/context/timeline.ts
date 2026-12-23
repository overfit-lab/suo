import { message, type Store } from "../storage/index.ts";
import type { Message } from "../contracts/index.ts";

export const journalLimits = { rows: 256, bytes: 128 * 1024 };

export function timelineVersion(store: Store, id: string) {
  return Number(
    store.db
      .prepare("SELECT revision FROM timeline_versions WHERE conversation=?")
      .get(id)?.revision ?? 0,
  );
}

export function timelineEnd(store: Store, id: string) {
  return Number(
    store.db
      .prepare(
        "SELECT max(position) AS last FROM timeline WHERE conversation=?",
      )
      .get(id)?.last ?? 0,
  );
}

export function timelineRows(
  store: Store,
  current: Pick<Message, "conversationId" | "id">,
  through: number,
  after = 0,
) {
  const chat = current.conversationId;
  const positions = new Map<
    string,
    { position: number; boundary: string | null }
  >();
  const entries = new Map<string, Message>();
  let bytes = 0;
  let omitted = false;
  const add = (row: unknown) => {
    if (!row) return;
    const entry = message(row);
    if (entries.has(entry.id)) return;
    const size =
      Buffer.byteLength(entry.text) +
      Buffer.byteLength(JSON.stringify(entry.meta));
    if (
      bytes + size > journalLimits.bytes ||
      entries.size >= journalLimits.rows
    ) {
      omitted = true;
      return;
    }
    bytes += size;
    entries.set(entry.id, entry);
    const { position, boundary } = row as {
      position: number;
      boundary: string | null;
    };
    positions.set(entry.id, { position, boundary });
  };
  const columns = `t.position,t.boundary,m.id,m.conversation,m.seq,m.role,m.created,m.source,m.status,m.meta,
    CASE WHEN length(m.text)>8000 THEN substr(m.text,1,3980)||char(10)||'[middle omitted]'||char(10)||substr(m.text,-3980) ELSE m.text END AS text`;
  const query = `SELECT ${columns} FROM timeline t JOIN messages m ON m.id=t.message
    WHERE t.conversation=? AND t.position>? AND t.position<=? AND m.id<>?
    AND coalesce(json_extract(m.meta,'$.error'),0)=0 AND coalesce(json_extract(m.meta,'$.command'),0)=0`;
  const args = [chat, after, through, current.id];
  for (const [role, order] of [
    ["user", "ASC"],
    ["user", "DESC"],
    ["assistant", "DESC"],
  ]) {
    add(
      store.db
        .prepare(`${query} AND m.role=? ORDER BY t.position ${order} LIMIT 1`)
        .get(...args, role),
    );
  }
  const rows = store.db
    .prepare(`${query} ORDER BY t.position DESC LIMIT ?`)
    .iterate(...args, journalLimits.rows + 1);
  for (const row of rows) {
    add(row);
    if (omitted) break;
  }
  return {
    rows: [...entries.values()].sort(
      (left, right) =>
        positions.get(left.id)!.position - positions.get(right.id)!.position,
    ),
    omitted,
    positions,
  };
}
