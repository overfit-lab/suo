import { mainConversationId } from "../contracts/conversation.ts";
import type { FeedItem, FeedSourceType } from "../contracts/feed.ts";
import { enqueue } from "../events/index.ts";
import type { Store } from "../storage/index.ts";
import type { ArticleReader } from "./article.ts";
import { MAX_ITEMS_PER_FEED, type ParsedFeedItem } from "./parse.ts";
import { loadFeedSeen, saveFeedSeen } from "./seen.ts";

export type FeedDelta = FeedItem & {
  feedId: string;
  feedTitle: string;
  feedUrl: string;
  sourceType: FeedSourceType | null;
};

export function enqueueFeedDelta(s: Store, delta: FeedDelta, checkTime: number) {
  enqueue(s, mainConversationId, {
    kind: "feed.new_item",
    id: `${delta.feedId}:${delta.id}`,
    source: "feed",
    occurredAt: checkTime,
    title: delta.title,
    feedId: delta.feedId,
    feedTitle: delta.feedTitle,
    itemId: delta.id,
    link: delta.link,
    notice: {
      title: delta.title.slice(0, 120),
      body: (delta.summary || delta.link).slice(0, 500),
      sourceLabel: `订阅源 · ${delta.feedTitle}`.slice(0, 80),
      links: [
        ...(URL.canParse(delta.link) &&
        /^https?:$/.test(new URL(delta.link).protocol)
          ? [{ kind: "url" as const, url: delta.link, label: "查看原文" }]
          : []),
        {
          kind: "page" as const,
          page: "设置",
          section: "feeds",
          label: "管理订阅源",
        },
      ],
    },
  });
}

export function applyParsedFeed(
  s: Store,
  articles: ArticleReader,
  feedId: string,
  opts: {
    now: number;
    url: string;
    discoveredFrom?: string;
    detectedTitle: string;
    parsedItems: ParsedFeedItem[];
    sourceType: FeedSourceType;
    seedOnly: boolean;
    preserveTitle?: boolean;
    etag?: string;
    lastModified?: string;
  },
) {
  return s.tx(() => {
    const row = s.need(feedId, "feed");
    const host = URL.canParse(opts.url) ? new URL(opts.url).host : opts.url;
    const nextTitle =
      !opts.preserveTitle &&
      opts.detectedTitle &&
      (!row.title || row.title === host || row.title === row.url)
        ? opts.detectedTitle.slice(0, 120)
        : row.title;

    const { key, storedIds, seenOrder } = loadFeedSeen(s, row);
    const seenSet = new Set(seenOrder);
    const existingItems: FeedItem[] = Array.isArray(row.items) ? row.items : [];
    const newEntries: FeedItem[] = [];
    const deltas: FeedDelta[] = [];

    for (const item of opts.parsedItems) {
      if (!item.id || seenSet.has(item.id)) continue;
      seenOrder.push(item.id);
      seenSet.add(item.id);
      const stamped: FeedItem = { ...item, seenAt: opts.now };
      newEntries.push(stamped);
      if (!opts.seedOnly) {
        deltas.push({
          ...stamped,
          feedId: row.id,
          feedTitle: nextTitle || opts.url,
          feedUrl: opts.url,
          sourceType: opts.sourceType,
        });
      }
    }

    let nextItems = existingItems;
    if (newEntries.length) {
      articles.evictFeed(row.id);
      nextItems =
        opts.sourceType === "html"
          ? newEntries.slice(0, 1)
          : [...newEntries, ...existingItems].slice(0, MAX_ITEMS_PER_FEED);
    } else if (opts.sourceType === "html" && existingItems.length > 1) {
      nextItems = existingItems.slice(0, 1);
    }

    if (storedIds.length !== seenOrder.length)
      saveFeedSeen(s, key, row.id, seenOrder, opts.now);

    const updated = s.patch(row.id, {
      url: opts.url,
      ...(opts.discoveredFrom ? { discoveredFrom: opts.discoveredFrom } : {}),
      title: nextTitle,
      sourceType: opts.sourceType,
      items: nextItems,
      ...(opts.etag ? { etag: opts.etag } : {}),
      ...(opts.lastModified ? { lastModified: opts.lastModified } : {}),
      lastChecked: opts.now,
      lastError: null,
    });
    return { row: updated, deltas };
  });
}
