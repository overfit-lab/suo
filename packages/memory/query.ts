import type { MemoryStatus } from "../contracts/memory.ts";
import type { Entry, Files } from "./files.ts";
import { orderMemory, type SearchIndex } from "./search.ts";

export type MemoryQueryOptions = {
  query?: string;
  includeArchive?: boolean;
  includeProposed?: boolean;
  status?: MemoryStatus;
};

export type MemoryConversation = {
  id?: string;
  visibility?: string;
  projectId?: string;
};

export function queryStatus(row: Entry) {
  return row.archived ? "archived" : row.status;
}

export function queryVisible(
  conversationId: string,
  entry: Entry,
  current: MemoryConversation,
) {
  if (
    current.visibility === "shared" &&
    !entry.outline &&
    entry.visibility === "private"
  )
    return false;
  return entry.scope === "project"
    ? entry.project === current.projectId
    : entry.scope !== "conversation" || entry.conversation === conversationId;
}

export function queryVisibleEntries(
  files: Files,
  conversationId?: string,
  current?: MemoryConversation,
) {
  files.refresh();
  return {
    shared: current?.visibility === "shared",
    entries: [...files.entries.values()].filter(
      (entry) =>
        !conversationId ||
        queryVisible(conversationId, entry, current ?? {}),
    ),
  };
}

/**
 * Single memory selection/ranking path shared by page(), recall(), owner() and
 * catalog(): visibility is applied before filtering, then FTS/in-memory rank or
 * pinned/updated ordering.
 */
export function isExpired(entry: Entry, nowSec = Math.floor(Date.now() / 1000)) {
  return entry.expires_at !== undefined && entry.expires_at <= nowSec;
}

export function selectMemoryEntries(
  files: Files,
  index: SearchIndex,
  shared: boolean,
  entries: Entry[],
  options: MemoryQueryOptions,
) {
  const includeArchive = options.includeArchive ?? true;
  const nowSec = Math.floor(Date.now() / 1000);
  const rows = entries.filter((entry) => {
    const expired = isExpired(entry, nowSec);
    if (!includeArchive && (entry.archived || expired)) return false;
    if (options.status !== undefined) {
      if (options.status === "proposed")
        return (
          queryStatus(entry) === "proposed" ||
          (!entry.archived && !expired && entry.pending_content !== undefined)
        );
      if (options.status === "archived") return entry.archived || expired;
      return !expired && queryStatus(entry) === options.status;
    }
    return options.includeProposed || entry.status === "confirmed";
  });
  const query = options.query?.trim() ?? "";
  return {
    matched: query
      ? index.search(files, rows, query, shared)
      : orderMemory(rows),
    confirmed: rows.filter((row) => row.status === "confirmed"),
  };
}
