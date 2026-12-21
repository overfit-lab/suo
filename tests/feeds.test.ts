import { test } from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./fixture.ts";
import { registry } from "../packages/tools/index.ts";
import {
  discoverAlternateFeeds,
  parseFeedPayload,
} from "../packages/feeds/parse.ts";
import { ARTICLE_TRUST_NOTICE } from "../packages/feeds/service.ts";

const rssV1 = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel>
  <title>Tech Notes</title>
  <item>
    <guid>item-1</guid>
    <title>First Post</title>
    <link>https://example.com/posts/1</link>
    <description><![CDATA[<p>Hello <b>world</b></p>]]></description>
    <pubDate>Mon, 21 Dec 2026 08:00:00 GMT</pubDate>
  </item>
</channel></rss>`;

const rssV2 = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel>
  <title>Tech Notes</title>
  <item>
    <guid>item-2</guid>
    <title>Second Post</title>
    <link>https://example.com/posts/2</link>
    <description>Fresh update</description>
  </item>
  <item>
    <guid>item-1</guid>
    <title>First Post</title>
    <link>https://example.com/posts/1</link>
    <description>Hello world</description>
  </item>
</channel></rss>`;

const atomFeed = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>Atom Stream</title>
  <entry>
    <id>atom-1</id>
    <title>Atom Entry</title>
    <link rel="alternate" href="https://example.com/atom/1"/>
    <summary>Atom summary</summary>
    <updated>2026-12-21T09:00:00Z</updated>
  </entry>
</feed>`;

const jsonFeed = JSON.stringify({
  version: "https://jsonfeed.org/version/1.1",
  title: "JSON Stream",
  items: [
    {
      id: "json-1",
      title: "JSON Entry",
      url: "https://example.com/json/1",
      content_text: "JSON body text",
      date_published: "2026-12-21T10:00:00Z",
    },
  ],
});

test("parses RSS, Atom, JSON Feed, and normalizes volatile HTML snapshots", () => {
  const rss = parseFeedPayload(Buffer.from(rssV1), "https://example.com/rss");
  assert.equal(rss.sourceType, "rss");
  assert.equal(rss.title, "Tech Notes");
  assert.equal(rss.items[0].link, "https://example.com/posts/1");
  assert.equal(rss.items[0].summary, "Hello world");

  const atom = parseFeedPayload(Buffer.from(atomFeed), "https://example.com/atom");
  assert.equal(atom.sourceType, "atom");
  assert.equal(atom.items[0].link, "https://example.com/atom/1");

  const jf = parseFeedPayload(
    Buffer.from(jsonFeed),
    "https://example.com/feed.json",
    "application/feed+json",
  );
  assert.equal(jf.sourceType, "json");
  assert.equal(jf.items[0].title, "JSON Entry");

  const htmlA = `<html><head><title>Status</title></head><body>
    <nav>Menu</nav><div class="cookie-banner">Accept</div>
    <main>All systems operational · 2 mins ago · 42 online</main>
    <footer>Copyright</footer></body></html>`;
  const htmlB = `<html><head><title>Status</title></head><body>
    <nav>Other Menu</nav><div class="sponsor-card">Ad</div>
    <main>All systems operational · 15 mins ago · 99 online</main>
    <footer>Footer</footer></body></html>`;
  const parsedA = parseFeedPayload(Buffer.from(htmlA), "https://example.com/status");
  const parsedB = parseFeedPayload(Buffer.from(htmlB), "https://example.com/status");
  assert.equal(parsedA.sourceType, "html");
  assert.equal(parsedA.items[0].id, parsedB.items[0].id);
  assert.doesNotMatch(parsedA.items[0].summary, /Accept|Copyright|Menu/);

  const discovered = discoverAlternateFeeds(
    Buffer.from(
      `<html><head><link rel="alternate" type="application/rss+xml" href="/rss.xml"></head></html>`,
    ),
    "https://example.com/blog",
  );
  assert.deepEqual(discovered, ["https://example.com/rss.xml"]);
});

test("feed service discovers alternate feeds, polls deltas, and reads persisted articles with cache and pagination", async (ctx) => {
  const { core } = fixture(ctx);
  let rssBody = rssV1;
  let articleFetches = 0;

  core.feeds.fetcher = async (url) => {
    if (url === "https://example.com/blog") {
      return {
        body: Buffer.from(
          `<html><head><title>Blog</title><link rel="alternate" type="application/rss+xml" href="/rss.xml"></head><body>Hi</body></html>`,
        ),
        contentType: "text/html",
      };
    }
    if (url === "https://example.com/rss.xml") {
      return { body: Buffer.from(rssBody), contentType: "application/rss+xml" };
    }
    throw new Error(`unexpected fetch ${url}`);
  };
  core.feeds.articleFetcher = async (url) => {
    articleFetches++;
    if (url === "https://example.com/posts/2") {
      return {
        body: Buffer.from(
          `<html><head><title>Post 2</title></head><body><nav>Nav</nav><article><p>${"Alpha ".repeat(30)}</p><p>Beta paragraph.</p></article></body></html>`,
        ),
        contentType: "text/html; charset=utf-8",
        finalUrl: url,
      };
    }
    return {
      body: Buffer.from([0x89, 0x50, 0x4e, 0x47]),
      contentType: "image/png",
      finalUrl: url,
    };
  };

  const tools = registry(core, "main", "run-1", AbortSignal.timeout(10_000));
  const sub = await tools.feed_subscribe.call({ url: "https://example.com/blog" });
  assert.equal(sub.subscribed.url, "https://example.com/rss.xml");
  assert.equal(sub.subscribed.sourceType, "rss");
  assert.equal(sub.discoveredFrom, "https://example.com/blog");
  // Seeding existing items emits no queued feed.new_item deliveries.
  assert.equal(
    core.s
      .byStatus("delivery", "queued")
      .filter((d) => d.event.kind === "feed.new_item").length,
    0,
  );

  // Polling with unchanged feed produces zero deltas.
  const quiet = await tools.feed_poll.call({ feedId: sub.subscribed.id });
  assert.equal(quiet.count, 0);

  // Updating feed produces exactly one delta and queues a feed.new_item event.
  rssBody = rssV2;
  const polled = await tools.feed_poll.call({ feedId: sub.subscribed.id });
  assert.equal(polled.count, 1);
  assert.equal(polled.newItems[0].id, "item-2");
  const deliveries = core.s
    .byStatus("delivery", "queued")
    .filter((d) => d.event.kind === "feed.new_item");
  assert.equal(deliveries.length, 1);
  assert.equal(deliveries[0].event.itemId, "item-2");

  // Read persisted article with pagination and cache reuse.
  const page1 = await tools.feed_read_article.call({
    feedId: sub.subscribed.id,
    itemId: "item-2",
    maxChars: 60,
    offset: 0,
  });
  assert.equal(page1.ok, true);
  assert.equal(page1.untrusted, true);
  assert.equal(page1.trustNotice, ARTICLE_TRUST_NOTICE);
  assert.equal(page1.truncated, true);
  assert.ok(page1.nextOffset && page1.nextOffset > 0);
  assert.doesNotMatch(page1.content, /Nav/);

  const page2 = await tools.feed_read_article.call({
    feedId: sub.subscribed.id,
    itemId: "item-2",
    maxChars: 500,
    offset: page1.nextOffset,
  });
  assert.match(page2.content, /Beta paragraph/);
  assert.equal(articleFetches, 1);

  // Rejects non-text article MIME.
  await assert.rejects(
    tools.feed_read_article.call({ feedId: sub.subscribed.id, itemId: "item-1" }),
    /Unsupported article content type/,
  );

  // Update modifies title, interval and URL, and rejects duplicate URLs.
  await core.feeds.subscribe({
    url: "https://example.com/other.xml",
    title: "Other",
  });
  const edited = core.feeds.update(sub.subscribed.id, {
    title: "Renamed Feed",
    intervalSeconds: 1800,
    url: "https://example.com/renamed.xml",
  });
  assert.equal(edited.feed.title, "Renamed Feed");
  assert.equal(edited.feed.intervalSeconds, 1800);
  assert.equal(edited.feed.url, "https://example.com/renamed.xml");
  assert.equal(edited.feed.lastChecked, null);
  assert.throws(
    () =>
      core.feeds.update(sub.subscribed.id, {
        url: "https://example.com/other.xml",
      }),
    /已存在/,
  );
  assert.throws(() => core.feeds.update("missing_id", { title: "X" }), /not found/i);
  core.feeds.unsubscribe("https://example.com/other.xml");

  // Unsubscribe removes feed.
  await tools.feed_unsubscribe.call({ id: sub.subscribed.id });
  const listed = await tools.feed_list.call({});
  assert.equal(listed.feeds.length, 0);
});
