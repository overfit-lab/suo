import type { Store } from "../storage/index.ts";

export function loadFeedSeen(
  s: Store,
  feed: { id: string; seenIds?: unknown },
) {
  const key = "feedSeen_" + feed.id;
  const record = s.get(key);
  const storedIds: string[] =
    record?.kind === "feedSeen" && Array.isArray(record.ids)
      ? (record.ids as unknown[]).filter(
          (value): value is string => typeof value === "string",
        )
      : [];
  const legacyIds: string[] = Array.isArray(feed.seenIds)
    ? feed.seenIds.filter(
        (value): value is string => typeof value === "string",
      )
    : [];
  return {
    key,
    storedIds,
    seenOrder: [...new Set([...storedIds, ...legacyIds])],
  };
}

export function saveFeedSeen(
  s: Store,
  key: string,
  feedId: string,
  ids: string[],
  now: number,
) {
  s.put("feedSeen", { feedId, ids, updatedAt: now }, key);
}

export function deleteFeedSeen(s: Store, feedId: string) {
  const key = "feedSeen_" + feedId;
  const item = s.get(key);
  if (item?.kind === "feedSeen") s.del(key);
}
