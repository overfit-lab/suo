import type { Store } from "../storage/index.ts";

export const MAX_STORED_SEEN_IDS = 2000;

export function loadFeedSeen(s: Store, feed: { id: string }) {
  const storedIds = s.feedSeen.get(feed.id);
  return {
    key: feed.id,
    storedIds,
    seenOrder: [...storedIds],
  };
}

export function saveFeedSeen(
  s: Store,
  _key: string,
  feedId: string,
  ids: string[],
  now: number,
) {
  const bounded =
    ids.length > MAX_STORED_SEEN_IDS ? ids.slice(-MAX_STORED_SEEN_IDS) : ids;
  s.feedSeen.save(feedId, bounded, now);
}

export function deleteFeedSeen(s: Store, feedId: string) {
  s.feedSeen.delete(feedId);
}
