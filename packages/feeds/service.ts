import { mainConversationId } from "../contracts/conversation.ts";
import type {
  FeedArticleResult,
  FeedItem,
  FeedSourceType,
  FeedSubscribeResult,
  FeedSubscription,
} from "../contracts/feed.ts";
import { ensure, type Store } from "../storage/index.ts";
import { publicUrl } from "../shared/net.ts";
import {
  ArticleReader,
  ARTICLE_TRUST_NOTICE,
  defaultFeedFetch,
  FEED_FETCH_TIMEOUT_MS,
  FEED_POLL_TIMEOUT_MS,
  scopedSignal,
  type FeedFetcher,
  type FetchResult,
} from "./article.ts";
import {
  discoverAlternateFeeds,
  parseFeedPayload,
} from "./parse.ts";
import { deleteFeedSeen } from "./seen.ts";
import { applyParsedFeed, enqueueFeedDelta, type FeedDelta } from "./apply.ts";

export { ARTICLE_TRUST_NOTICE, type FeedFetcher, type FetchResult };
export const DEFAULT_FEED_INTERVAL_SECONDS = 900;
export const MIN_FEED_INTERVAL_SECONDS = 5;
const POLL_CONCURRENCY = 4;
const MAX_DISCOVERY_CANDIDATES = 3;

export class FeedService {
  readonly #s: Store;
  readonly #articles: ArticleReader;
  #polling = false;
  fetcher: FeedFetcher;
  clock: () => number;

  constructor(
    s: Store,
    options: {
      fetcher?: FeedFetcher;
      articleFetcher?: FeedFetcher;
      clock?: () => number;
    } = {},
  ) {
    this.#s = s;
    this.clock = options.clock ?? Date.now;
    this.fetcher =
      options.fetcher ??
      ((url, signal, conditionals) =>
        defaultFeedFetch(
          url,
          signal,
          512 * 1024,
          12_000,
          conditionals,
          this.#s.prefs()["web.localAllowlist"],
        ));
    this.#articles = new ArticleReader({
      fetcher:
        options.articleFetcher ??
        ((url, signal) =>
          defaultFeedFetch(
            url,
            signal,
            2 * 1024 * 1024,
            8_000,
            undefined,
            this.#s.prefs()["web.localAllowlist"],
          )),
      clock: () => this.clock(),
    });
  }
  get articleFetcher() {
    return this.#articles.fetcher;
  }

  set articleFetcher(fn: FeedFetcher) {
    this.#articles.fetcher = fn;
  }

  #rows() {
    return this.#s.all("feed");
  }

  #publicFeed(row: any): FeedSubscription {
    const items: FeedItem[] = Array.isArray(row.items) ? row.items : [];
    return {
      id: row.id,
      url: row.url,
      title: row.title || row.url,
      sourceType: (row.sourceType ?? null) as FeedSourceType | null,
      intervalSeconds: Number(row.intervalSeconds || DEFAULT_FEED_INTERVAL_SECONDS),
      created: row.created,
      lastChecked: row.lastChecked ?? null,
      lastError: row.lastError ?? null,
      ...(row.discoveredFrom ? { discoveredFrom: row.discoveredFrom } : {}),
      itemCount: items.length,
      latest: items[0] ?? null,
    };
  }

  list(): FeedSubscription[] {
    return this.#rows().map((row) => this.#publicFeed(row));
  }

  async subscribe(
    input: {
      url: string;
      title?: string;
      intervalSeconds?: number;
      seedExisting?: boolean;
    },
    signal?: AbortSignal,
  ): Promise<FeedSubscribeResult> {
    const cleanUrl = publicUrl(input.url.trim()).href;
    const interval = Math.max(
      MIN_FEED_INTERVAL_SECONDS,
      Number(input.intervalSeconds || DEFAULT_FEED_INTERVAL_SECONDS),
    );
    const customTitle = (input.title || "").trim().slice(0, 120);
    const seedExisting = input.seedExisting ?? true;

    const existing = this.#rows().find((row) => row.url === cleanUrl);
    if (existing) {
      const updated = this.#s.patch(existing.id, {
        ...(customTitle ? { title: customTitle } : {}),
        intervalSeconds: interval,
      });
      return { subscribed: this.#publicFeed(updated), already: true };
    }

    const host = new URL(cleanUrl).host || cleanUrl;
    const row = this.#s.put("feed", {
      conversationId: mainConversationId,
      url: cleanUrl,
      title: customTitle || host.slice(0, 120),
      sourceType: null,
      intervalSeconds: interval,
      lastChecked: null,
      lastError: null,
      items: [],
    });

    if (!seedExisting) return { subscribed: this.#publicFeed(row) };

    const seedTs = this.clock();
    let fetched: FetchResult;
    try {
      fetched = await this.fetcher(
        cleanUrl,
        scopedSignal(signal, FEED_FETCH_TIMEOUT_MS),
      );
    } catch (error) {
      const failed = this.#s.patch(row.id, {
        lastChecked: seedTs,
        lastError: String((error as Error)?.message || error).slice(0, 240),
      });
      return { subscribed: this.#publicFeed(failed) };
    }

    let parsed = parseFeedPayload(
      fetched.body,
      cleanUrl,
      fetched.contentType,
      fetched.finalUrl || cleanUrl,
    );
    let discoveredUrl: string | undefined;

    if (parsed.sourceType === "html") {
      const candidates = discoverAlternateFeeds(fetched.body, fetched.finalUrl || cleanUrl).slice(
        0,
        MAX_DISCOVERY_CANDIDATES,
      );
      for (const candidate of candidates) {
        try {
          const candRes = await this.fetcher(
            candidate,
            scopedSignal(signal, FEED_FETCH_TIMEOUT_MS),
          );
          const candParsed = parseFeedPayload(
            candRes.body,
            candidate,
            candRes.contentType,
            candRes.finalUrl || candidate,
          );
          if (candParsed.sourceType !== "html") {
            discoveredUrl = candidate;
            parsed = candParsed;
            break;
          }
        } catch {
          continue;
        }
      }
    }

    if (discoveredUrl) {
      const dup = this.#rows().find(
        (item) => item.url === discoveredUrl && item.id !== row.id,
      );
      if (dup) {
        this.#s.del(row.id);
        const updated = this.#s.patch(dup.id, {
          ...(customTitle ? { title: customTitle } : {}),
          intervalSeconds: interval,
        });
        return {
          subscribed: this.#publicFeed(updated),
          already: true,
          discoveredFrom: cleanUrl,
        };
      }
    }

    const finalUrl = discoveredUrl ?? cleanUrl;
    const patched = applyParsedFeed(this.#s, this.#articles, row.id, {
      now: seedTs,
      url: finalUrl,
      discoveredFrom: discoveredUrl ? cleanUrl : undefined,
      detectedTitle: parsed.title,
      parsedItems: parsed.items,
      sourceType: parsed.sourceType,
      seedOnly: true,
      preserveTitle: Boolean(customTitle),
      etag: fetched.etag,
      lastModified: fetched.lastModified,
    });

    const result: FeedSubscribeResult = {
      subscribed: this.#publicFeed(patched.row),
    };
    if (discoveredUrl) result.discoveredFrom = cleanUrl;
    else if (parsed.sourceType === "html")
      result.warning =
        "No RSS, Atom, or JSON Feed was discovered at this URL; fell back to HTML webpage snapshots.";
    return result;
  }

  update(
    id: string,
    input: { url?: string; title?: string; intervalSeconds?: number },
  ) {
    const found = this.#rows().find((row) => row.id === id.trim());
    ensure(found, `Feed not found: ${id}`, 404);
    const changes: Record<string, unknown> = {};
    if (input.url !== undefined) {
      const cleanUrl = publicUrl(input.url.trim()).href;
      if (cleanUrl !== found.url) {
        ensure(
          !this.#rows().some((row) => row.id !== found.id && row.url === cleanUrl),
          "该订阅地址已存在",
          409,
        );
        this.#articles.evictFeed(found.id);
        deleteFeedSeen(this.#s, found.id);
        changes.url = cleanUrl;
        changes.sourceType = null;
        changes.lastChecked = null;
        changes.lastError = null;
        changes.discoveredFrom = null;
        changes.items = [];
        changes.etag = null;
        changes.lastModified = null;
      }
    }
    if (input.title !== undefined) {
      const cleanTitle = input.title.trim().slice(0, 120);
      ensure(cleanTitle, "请输入显示名称");
      changes.title = cleanTitle;
    }
    if (input.intervalSeconds !== undefined) {
      changes.intervalSeconds = Math.max(
        MIN_FEED_INTERVAL_SECONDS,
        Number(input.intervalSeconds),
      );
    }
    const updated = Object.keys(changes).length
      ? this.#s.patch(found.id, changes)
      : found;
    return { feed: this.#publicFeed(updated) };
  }

  unsubscribe(idOrUrl: string) {
    const target = idOrUrl.trim();
    const found = this.#rows().find(
      (row) => row.id === target || row.url === target,
    );
    ensure(found, `Feed not found: ${target}`, 404);
    this.#articles.evictFeed(found.id);
    deleteFeedSeen(this.#s, found.id);
    this.#s.del(found.id);
    return { unsubscribed: found.id, url: found.url };
  }

  readItems(feedId?: string, limit = 20) {
    const cap = Math.max(1, Math.min(100, Number(limit || 20)));
    const rows: (FeedItem & {
      feedId: string;
      feedTitle: string;
      sourceType: FeedSourceType | null;
    })[] = [];
    for (const feed of this.#rows()) {
      if (feedId && feed.id !== feedId) continue;
      for (const item of (feed.items ?? []) as FeedItem[]) {
        rows.push({
          ...item,
          feedId: feed.id,
          feedTitle: feed.title || feed.url,
          sourceType: feed.sourceType ?? null,
        });
      }
    }
    rows.sort((a, b) => (b.seenAt || 0) - (a.seenAt || 0));
    return rows.slice(0, cap);
  }

  readArticle(
    feedId: string,
    itemId: string,
    options: { maxChars?: number; offset?: number } = {},
    signal = AbortSignal.timeout(12_000),
  ): Promise<FeedArticleResult> {
    const fid = feedId.trim();
    const iid = itemId.trim();
    ensure(fid && iid, "Specify feedId and itemId");
    const feed = this.#s.need(fid, "feed");
    const item = ((feed.items ?? []) as FeedItem[]).find((it) => it.id === iid);
    ensure(item, `Item ${iid} not found in feed ${fid}`, 404);
    return this.#articles.read(
      { id: feed.id, title: feed.title || feed.url, url: feed.url },
      item,
      options,
      signal,
    );
  }

  async poll(
    feedId?: string,
    options: { force?: boolean; now?: number } = {},
    signal?: AbortSignal,
  ) {
    const now = options.now ?? this.clock();
    const force = options.force ?? true;
    const targets = this.#rows().filter((feed) => {
      if (feedId && feed.id !== feedId) return false;
      const last = feed.lastChecked;
      const intervalMs =
        Number(feed.intervalSeconds || DEFAULT_FEED_INTERVAL_SECONDS) * 1000;
      return force || last == null || now - last >= intervalMs;
    });

    const deltas: FeedDelta[] = [];

    const pollOne = async (target: any) => {
      const checkTime = this.clock();
      try {
        const fetched = await this.fetcher(
          target.url,
          scopedSignal(signal, FEED_POLL_TIMEOUT_MS),
          {
            etag: target.etag || undefined,
            lastModified: target.lastModified || undefined,
          },
        );
        if (fetched.notModified) {
          if (this.#s.get(target.id)) {
            this.#s.patch(target.id, {
              lastChecked: checkTime,
              lastError: null,
              ...(fetched.etag ? { etag: fetched.etag } : {}),
              ...(fetched.lastModified
                ? { lastModified: fetched.lastModified }
                : {}),
            });
          }
          return;
        }
        const parsed = parseFeedPayload(
          fetched.body,
          target.url,
          fetched.contentType,
          fetched.finalUrl || target.url,
        );
        const applied = applyParsedFeed(this.#s, this.#articles, target.id, {
          now: checkTime,
          url: target.url,
          detectedTitle: parsed.title,
          parsedItems: parsed.items,
          sourceType: parsed.sourceType,
          seedOnly: false,
          etag: fetched.etag,
          lastModified: fetched.lastModified,
        });
        for (const delta of applied.deltas) {
          deltas.push(delta);
          enqueueFeedDelta(this.#s, delta, checkTime);
        }
      } catch (error) {
        if (this.#s.get(target.id)) {
          this.#s.patch(target.id, {
            lastChecked: checkTime,
            lastError: String((error as Error)?.message || error).slice(0, 240),
          });
        }
      }
    };

    const queue = [...targets];
    const workers = Array.from(
      { length: Math.min(POLL_CONCURRENCY, queue.length) },
      async () => {
        while (queue.length) {
          const next = queue.shift();
          if (next) await pollOne(next);
        }
      },
    );
    await Promise.all(workers);
    return deltas;
  }

  pollDue(now = this.clock()) {
    if (this.#polling) return;
    const due = this.#rows().some((feed) => {
      const intervalMs =
        Number(feed.intervalSeconds || DEFAULT_FEED_INTERVAL_SECONDS) * 1000;
      return feed.lastChecked == null || now - feed.lastChecked >= intervalMs;
    });
    if (!due) return;
    this.#polling = true;
    void this.poll(undefined, { force: false, now })
      .catch(() => {})
      .finally(() => {
        this.#polling = false;
      });
  }
}
