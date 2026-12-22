import { ensure, type Store } from "../storage/index.ts";
import type { InboxFilter, Item } from "../contracts/index.ts";

const pageSize = 40;
const active = `coalesce(json_extract(payload,'$.archived'),0)=0`;
const unread = `json_extract(payload,'$.read')=0`;
const filters = new Map<InboxFilter, string>([
  ["active", active],
  ["unread", `${active} AND ${unread}`],
  ["archive", `NOT (${active})`],
]);
export function inboxCounts(s: Store) {
  const row = s.db
    .prepare(
      `SELECT count(*) AS total, count(*) FILTER (WHERE ${unread}) AS unread FROM items WHERE kind='inbox' AND ${active}`,
    )
    .get()!;
  return { total: Number(row.total), unread: Number(row.unread) };
}
export function inboxItem(s: Store, id: string) {
  return s.need(id, "inbox");
}
export function inboxPage(s: Store, filter: string, before?: string) {
  const condition = filters.get(filter as InboxFilter);
  ensure(condition, "请选择收件箱分类");
  const cursor = before ? s.need(before, "inbox") : null;
  const records = s.db
    .prepare(
      `SELECT id,payload FROM items WHERE kind='inbox' AND ${condition} ${cursor ? "AND (json_extract(payload,'$.created'),id) < (?,?)" : ""} ORDER BY json_extract(payload,'$.created') DESC,id DESC LIMIT ${pageSize + 1}`,
    )
    .all(...(cursor ? [cursor.created, cursor.id] : []));
  return {
    rows: records
      .slice(0, pageSize)
      .map((row) => JSON.parse(String(row.payload)) as Item),
    next: records.length > pageSize ? String(records[pageSize - 1].id) : null,
  };
}
export function updateInbox(
  s: Store,
  change: string,
  args: { id?: string; expectedRevision?: number },
) {
  return s.tx(() => {
    if (change === "readAll" || change === "archiveRead") {
      const read = change === "readAll";
      const ids = s.db
        .prepare(
          `SELECT id FROM items WHERE kind='inbox' AND ${active} AND ${read ? unread : `NOT (${unread})`}`,
        )
        .all();
      for (const { id } of ids)
        s.patch(String(id), read ? { read: true } : { archived: true });
      return { count: ids.length };
    }
    ensure(args.id, "请选择通知");
    const row = s.need(args.id, "inbox");
    ensure(
      row.revision === args.expectedRevision,
      "通知已更新，请刷新后重试",
      409,
    );
    switch (change) {
      case "archive":
        return s.patch(row.id, { archived: true, read: true });
      case "restore":
        return s.patch(row.id, { archived: false });
      case "read":
      case "unread":
        ensure(!row.archived, "请先恢复这条通知");
        return s.patch(row.id, { read: change === "read" });
      default:
        throw new Error("请指定收件箱操作");
    }
  });
}
