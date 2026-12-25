import type { Store } from "../storage/index.ts";

export const MAX_STORED_SEEN_IDS = 2000;

export function loadFeedSeen(s: Store, feed: { id: string }) {
  const key = "feedSeen_" + feed.id;
  const record = s.get(key);
  const storedIds: string[] =
    record?.kind === "feedSeen" && Array.isArray(record.ids)
      ? (record.ids as unknown[]).filter(
          (value): value is string => typeof value === "string",
        )
      : [];
  return {
    key,
    storedIds,
    seenOrder: [...storedIds],
  };
}

export function saveFeedSeen(
  s: Store,
  key: string,
  feedId: string,
  ids: string[],
  now: number,
) {
  const bounded =
    ids.length > MAX_STORED_SEEN_IDS ? ids.slice(-MAX_STORED_SEEN_IDS) : ids;
  s.put("feedSeen", { feedId, ids: bounded, updatedAt: now }, key);
}

export function deleteFeedSeen(s: Store, feedId: string) {
  const key = "feedSeen_" + feedId;
  const item = s.get(key);
  if (item?.kind === "feedSeen") s.del(key);
}
