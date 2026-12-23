import { test } from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./fixture.ts";
import { registry } from "./tools.ts";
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


test("feed parser resolves relative links, namespaces, CDATA, enclosures and JSON attachments", () => {
  const rss = `<?xml version="1.0"?>
<rss xmlns:content="http://purl.org/rss/1.0/modules/content/"
     xmlns:dc="http://purl.org/dc/elements/1.1/"
     xmlns:media="http://search.yahoo.com/mrss/">
  <channel><title>Namespaced</title><item>
    <title>Post</title>
    <link>/posts/1</link>
    <content:encoded><![CDATA[<p>Body <b>bold</b></p>]]></content:encoded>
    <dc:date>2026-12-21</dc:date>
    <media:content url="/media/audio.mp3" type="audio/mpeg" />
  </item></channel>
</rss>`;
  const parsed = parseFeedPayload(Buffer.from(rss), "https://example.com/feed.xml");
  assert.equal(parsed.sourceType, "rss");
  assert.equal(parsed.items[0].link, "https://example.com/posts/1");
  assert.equal(parsed.items[0].summary, "Body bold");
  assert.equal(parsed.items[0].published, "2026-12-21");
  assert.equal(parsed.items[0].enclosure?.url, "https://example.com/media/audio.mp3");

  const atom = `<feed xmlns="http://www.w3.org/2005/Atom"><title>Atom</title><entry>
    <id>e1</id><title>Entry</title>
    <link rel="enclosure" href="media/a.mp3" type="audio/mpeg" />
    <link rel="alternate" href="../post" />
    <summary>Summary</summary><published>2026-12-21T00:00:00Z</published>
  </entry></feed>`;
  const atomParsed = parseFeedPayload(Buffer.from(atom), "https://example.com/blog/atom.xml");
  assert.equal(atomParsed.items[0].link, "https://example.com/post");
  assert.equal(atomParsed.items[0].enclosure?.url, "https://example.com/blog/media/a.mp3");

  const json = JSON.stringify({
    version: "https://jsonfeed.org/version/1.1",
    title: "JSON",
    items: [
      {
        id: 1,
        title: "Item",
        url: "posts/2",
        content_text: "Body",
        date_published: "2026-12-21",
        attachments: [{ url: "files/a.bin", mime_type: "application/octet-stream", size_in_bytes: 4 }],
      },
    ],
  });
  const jsonParsed = parseFeedPayload(
    Buffer.from(json),
    "https://example.com/feed.json",
    "application/feed+json",
  );
  assert.equal(jsonParsed.items[0].link, "https://example.com/posts/2");
  assert.deepEqual(jsonParsed.items[0].enclosure, {
    url: "https://example.com/files/a.bin",
    type: "application/octet-stream",
    length: 4,
  });
});

test("feed service keeps durable seen ids past the compatibility window and scopes fetch timeouts per feed", async (ctx) => {
  const { core } = fixture(ctx);
  const rss = (ids: string[]) =>
    `<?xml version="1.0"?><rss version="2.0"><channel><title>T</title>${ids
      .map(
        (id) =>
          `<item><guid>${id}</guid><title>${id}</title><description>${id}</description></item>`,
      )
      .join("")}</channel></rss>`;
  const bodies = new Map<string, string>();
  const calls: { url: string; signal: AbortSignal }[] = [];
  core.feeds.fetcher = async (url, signal) => {
    calls.push({ url, signal });
    return {
      body: Buffer.from(bodies.get(url) ?? rss([])),
      contentType: "application/rss+xml",
    };
  };
  const a = (
    await core.feeds.subscribe({
      url: "https://example.com/a.xml",
      seedExisting: false,
    })
  ).subscribed;
  const b = (
    await core.feeds.subscribe({
      url: "https://example.com/b.xml",
      seedExisting: false,
    })
  ).subscribed;
  bodies.set(a.url, rss(["shared"]));
  bodies.set(b.url, rss(["shared"]));
  await core.feeds.poll(undefined, { force: true });
  const signalA = calls.find((call) => call.url === a.url)!.signal;
  const signalB = calls.find((call) => call.url === b.url)!.signal;
  assert.notEqual(signalA, signalB);
  assert.equal(signalA.aborted, false);
  assert.equal(signalB.aborted, false);

  for (let batch = 0; batch < 8; batch++) {
    const ids = Array.from({ length: 40 }, (_, index) =>
      String(batch * 40 + index + 1),
    );
    bodies.set(a.url, rss(ids));
    const deltas = await core.feeds.poll(a.id, { force: true });
    assert.equal(deltas.length, 40);
  }
  const row = core.s.all("feed").find((feed) => feed.id === a.id)!;
  assert.equal(row.seenIds.length, 300);
  assert.equal(row.seenIds.includes("1"), false);
  const durable = core.s.get("feedSeen_" + a.id)!;
  assert.equal(durable.kind, "feedSeen");
  assert.equal(durable.ids.length, 321);
  assert.equal(durable.ids.includes("1"), true);
  assert.equal(durable.ids.includes("shared"), true);

  bodies.set(a.url, rss(["1", "321"]));
  const resumed = await core.feeds.poll(a.id, { force: true });
  assert.deepEqual(resumed.map((item) => item.id), ["321"]);
});
