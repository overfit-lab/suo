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
export function selectMemoryEntries(
  files: Files,
  index: SearchIndex,
  shared: boolean,
  entries: Entry[],
  options: MemoryQueryOptions,
) {
  const includeArchive = options.includeArchive ?? true;
  const rows = entries.filter((entry) => {
    if (!includeArchive && entry.archived) return false;
    if (options.status !== undefined) {
      if (options.status === "proposed")
        return (
          queryStatus(entry) === "proposed" ||
          (!entry.archived && entry.pending_content !== undefined)
        );
      return queryStatus(entry) === options.status;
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
