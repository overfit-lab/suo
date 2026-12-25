import { createHash } from "node:crypto";
import { DOMParser, parseHTML } from "linkedom";
import type { FeedEnclosure, FeedSourceType } from "../contracts/feed.ts";
import { decodeTextBytes, pruneWebDocument } from "./webExtract.ts";

export const MAX_ITEMS_PER_FEED = 40;

export interface ParsedFeedItem {
  id: string;
  title: string;
  link: string;
  summary: string;
  published: string;
  enclosure?: FeedEnclosure;
}

export interface ParsedFeed {
  title: string;
  items: ParsedFeedItem[];
  sourceType: FeedSourceType;
}

const VOLATILE_AGE_RE =
  /\bjust\s+now\b|\b\d+\s*(?:s|sec|secs|second|seconds|m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days|w|wk|wks|week|weeks)\s+ago\b/gi;
const VOLATILE_COUNTER_RE =
  /\b\d[\d,.]*[kKmM]?\s+(?:online|viewing|watching|active\s+users?|views|visitors)\b/gi;
const CTRL_CHARS_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g;
const FEED_LINK_TYPES = new Set([
  "application/rss+xml",
  "application/atom+xml",
  "application/feed+json",
]);

function sha(input: string) {
  return createHash("sha256").update(input, "utf8").digest("hex").slice(0, 16);
}

function collapseWs(text: string, limit?: number) {
  const cleaned = text.replace(/\s+/g, " ").trim();
  if (limit !== undefined && cleaned.length > limit)
    return cleaned.slice(0, Math.max(1, limit - 1)).trimEnd() + "…";
  return cleaned;
}

function decodeEntities(raw: string) {
  return raw
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : "";
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : "";
    })
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&");
}

export function stripHtml(raw: string, limit = 400) {
  const text = String(raw || "");
  if (!text) return "";
  if (!text.includes("<")) return collapseWs(decodeEntities(text), limit);
  const { document } = parseHTML(`<div>${text}</div>`);
  for (const el of document.querySelectorAll(
    "script,style,noscript,svg,template",
  ))
    el.remove();
  for (const el of document.querySelectorAll(
    "p,div,br,li,tr,h1,h2,h3,h4,h5,h6,blockquote,hr",
  ))
    el.append(" ");
  return collapseWs(document.documentElement?.textContent ?? "", limit);
}

function normalizeFingerprint(text: string) {
  return collapseWs(
    text.replace(VOLATILE_AGE_RE, " ").replace(VOLATILE_COUNTER_RE, " "),
  );
}

function childElements(element: any): any[] {
  return element ? Array.from(element.children ?? []) : [];
}

function localTag(element: any) {
  const tag = String(element?.localName || element?.tagName || "");
  return tag.toLowerCase().split(":").pop() || "";
}

function childByNames(element: any, names: string[]) {
  const children = childElements(element);
  for (const name of names) {
    const target = name.toLowerCase();
    const hit = children.find((child) => {
      const full = String(child?.tagName || "").toLowerCase();
      return localTag(child) === target || full === target;
    });
    if (hit) return hit;
  }
}

function textOf(element: any, limit?: number) {
  const text = String(element?.textContent ?? "")
    .replace(/\s+/g, " ")
    .trim();
  return limit ? text.slice(0, limit) : text;
}

function attrOf(element: any, name: string) {
  return String(element?.getAttribute?.(name) ?? "").trim();
}

function resolveFeedUrl(raw: string, baseUrl: string) {
  const value = raw.trim();
  if (!value) return "";
  try {
    return new URL(value, baseUrl).href;
  } catch {
    return value;
  }
}

function enclosureOf(element: any): FeedEnclosure | undefined {
  if (!element) return undefined;
  const url = attrOf(element, "url") || attrOf(element, "href");
  if (!url) return undefined;
  const type = attrOf(element, "type");
  const lengthRaw = attrOf(element, "length") || attrOf(element, "size_in_bytes");
  const length = Number.parseInt(lengthRaw, 10);
  return {
    url,
    ...(type ? { type } : {}),
    ...(Number.isFinite(length) && length >= 0 ? { length } : {}),
  };
}

function rssEnclosure(item: any, depth = 0): FeedEnclosure | undefined {
  if (depth > 3) return undefined;
  for (const child of childElements(item)) {
    const tag = localTag(child);
    if (tag !== "enclosure" && tag !== "content" && tag !== "group") continue;
    const found = enclosureOf(child);
    if (found) return found;
    if (tag === "group") {
      const nested = rssEnclosure(child, depth + 1);
      if (nested) return nested;
    }
  }
}

function rssLink(item: any) {
  for (const child of childElements(item)) {
    if (localTag(child) !== "link") continue;
    const value = textOf(child) || attrOf(child, "href");
    if (value) return value;
  }
  return "";
}

function atomLinks(entry: any) {
  let alternate = "";
  let enclosure: FeedEnclosure | undefined;
  for (const child of childElements(entry)) {
    if (localTag(child) !== "link") continue;
    const href = attrOf(child, "href") || textOf(child);
    if (!href) continue;
    const rel = (attrOf(child, "rel") || "alternate").toLowerCase();
    if (rel === "enclosure") {
      if (!enclosure) enclosure = enclosureOf(child);
      continue;
    }
    if (!alternate && rel === "alternate") alternate = href;
  }
  return { alternate, enclosure };
}

function parseRssItem(item: any, baseUrl: string, feedUrl: string) {
  const title = stripHtml(textOf(childByNames(item, ["title"]), 200), 200);
  const rawLink = rssLink(item);
  const enclosure = rssEnclosure(item);
  const link =
    resolveFeedUrl(rawLink, baseUrl) ||
    (enclosure ? resolveFeedUrl(enclosure.url, baseUrl) : "") ||
    feedUrl;
  const summary = stripHtml(
    textOf(childByNames(item, ["description", "encoded", "summary"])),
    400,
  );
  const published = textOf(
    childByNames(item, ["pubdate", "date", "published", "updated"]),
  );
  const guid = textOf(childByNames(item, ["guid", "id"]));
  const id = guid || sha(`${title}|${link}|${summary.slice(0, 120)}`);
  if (!title && !summary) return;
  return {
    id,
    title: title || summary.slice(0, 80),
    link,
    summary,
    published,
    ...(enclosure
      ? { enclosure: { ...enclosure, url: resolveFeedUrl(enclosure.url, baseUrl) } }
      : {}),
  } satisfies ParsedFeedItem;
}

function parseAtomEntry(entry: any, baseUrl: string, feedUrl: string) {
  const title = stripHtml(textOf(childByNames(entry, ["title"]), 200), 200);
  const { alternate, enclosure } = atomLinks(entry);
  const link =
    resolveFeedUrl(alternate, baseUrl) ||
    (enclosure ? resolveFeedUrl(enclosure.url, baseUrl) : "") ||
    feedUrl;
  const summary = stripHtml(
    textOf(childByNames(entry, ["summary", "content"])),
    400,
  );
  const published = textOf(
    childByNames(entry, ["updated", "published"]),
  );
  const idText = textOf(childByNames(entry, ["id"]));
  const id = idText || sha(`${title}|${link}|${summary.slice(0, 120)}`);
  if (!title && !summary) return;
  return {
    id,
    title: title || summary.slice(0, 80),
    link,
    summary,
    published,
    ...(enclosure
      ? { enclosure: { ...enclosure, url: resolveFeedUrl(enclosure.url, baseUrl) } }
      : {}),
  } satisfies ParsedFeedItem;
}

function parseXmlFeed(text: string, baseUrl: string): ParsedFeed | undefined {
  let parsed: any;
  try {
    parsed = new DOMParser().parseFromString(text, "text/xml");
  } catch {
    return;
  }
  const document = parsed?.documentElement ? parsed : parsed?.document;
  const root = document?.documentElement;
  if (!root) return;
  const rootName = localTag(root);
  if (rootName === "rss" || rootName === "rdf") {
    const channel = childByNames(root, ["channel"]) ?? root;
    const feedTitle = stripHtml(
      textOf(childByNames(channel, ["title"]), 120),
      120,
    );
    const itemNodes =
      rootName === "rdf"
        ? childElements(root).filter((el) => localTag(el) === "item")
        : childElements(channel).filter((el) => localTag(el) === "item");
    const items: ParsedFeedItem[] = [];
    for (const node of itemNodes) {
      const item = parseRssItem(node, baseUrl, baseUrl);
      if (item) items.push(item);
      if (items.length >= MAX_ITEMS_PER_FEED) break;
    }
    return { title: feedTitle, items, sourceType: "rss" };
  }
  if (rootName === "feed") {
    const feedTitle = stripHtml(
      textOf(childByNames(root, ["title"]), 120),
      120,
    );
    const items: ParsedFeedItem[] = [];
    for (const node of childElements(root)) {
      if (localTag(node) !== "entry") continue;
      const item = parseAtomEntry(node, baseUrl, baseUrl);
      if (item) items.push(item);
      if (items.length >= MAX_ITEMS_PER_FEED) break;
    }
    return { title: feedTitle, items, sourceType: "atom" };
  }
}

function parseJsonFeed(text: string, baseUrl: string): ParsedFeed | undefined {
  let doc: any;
  try {
    doc = JSON.parse(text);
  } catch {
    return;
  }
  if (!doc || typeof doc !== "object" || !Array.isArray(doc.items)) return;
  const title = String(doc.title || "").trim().slice(0, 120);
  const items: ParsedFeedItem[] = [];
  for (const entry of doc.items.slice(0, MAX_ITEMS_PER_FEED)) {
    if (!entry || typeof entry !== "object") continue;
    const et = String(entry.title || "").trim().slice(0, 200);
    const attachment = Array.isArray(entry.attachments)
      ? entry.attachments.find((item: any) => item && typeof item.url === "string")
      : undefined;
    const enclosure = attachment
      ? {
          url: resolveFeedUrl(String(attachment.url), baseUrl),
          ...(attachment.mime_type
            ? { type: String(attachment.mime_type) }
            : {}),
          ...(Number.isFinite(Number(attachment.size_in_bytes))
            ? { length: Number(attachment.size_in_bytes) }
            : {}),
        }
      : undefined;
    const rawLink = String(entry.url || entry.external_url || "").trim();
    const el =
      resolveFeedUrl(rawLink, baseUrl) || enclosure?.url || baseUrl;
    const es = stripHtml(
      entry.summary || entry.content_text || entry.content_html || "",
      400,
    );
    const ep = String(
      entry.date_published || entry.date_modified || "",
    ).trim();
    const eid =
      String(entry.id ?? "").trim() ||
      sha(`${et}|${el}|${es.slice(0, 120)}`);
    if (et || es) {
      items.push({
        id: eid,
        title: et || es.slice(0, 80),
        link: el,
        summary: es,
        published: ep,
        ...(enclosure ? { enclosure } : {}),
      });
    }
  }
  return { title, items, sourceType: "json" };
}

export function discoverAlternateFeeds(rawBytes: Buffer, baseUrl: string) {
  if (!rawBytes.length) return [];
  const text = rawBytes.toString("utf8");
  const { document } = parseHTML(text);
  const seen = new Set<string>();
  const discovered: string[] = [];
  for (const link of document.querySelectorAll("link[rel][href]")) {
    const rels = String(link.getAttribute("rel") || "")
      .toLowerCase()
      .split(/\s+/);
    if (!rels.includes("alternate")) continue;
    const mime = String(link.getAttribute("type") || "")
      .split(";")[0]
      .trim()
      .toLowerCase();
    if (!FEED_LINK_TYPES.has(mime)) continue;
    const href = String(link.getAttribute("href") || "").trim();
    if (!href || !URL.canParse(href, baseUrl)) continue;
    const resolved = new URL(href, baseUrl);
    if (!["http:", "https:"].includes(resolved.protocol)) continue;
    const hrefStr = resolved.href;
    if (hrefStr === baseUrl || seen.has(hrefStr)) continue;
    seen.add(hrefStr);
    discovered.push(hrefStr);
  }
  return discovered;
}

export function parseFeedPayload(
  rawBytes: Buffer,
  url: string,
  contentType = "",
  baseUrl = url,
): ParsedFeed {
  const charsetMatch = /charset=([^;\s]+)/i.exec(contentType);
  const charset = charsetMatch?.[1]?.replace(/^["']|["']$/g, "") || "utf-8";
  const text = decodeTextBytes(rawBytes, charset).trim();
  if (!text) return { title: "", items: [], sourceType: "html" };

  if (text.startsWith("{") || contentType.toLowerCase().includes("json")) {
    const parsed = parseJsonFeed(text, baseUrl);
    if (parsed) return parsed;
  }
  if (text.startsWith("<")) {
    const parsed = parseXmlFeed(text, baseUrl);
    if (parsed) return parsed;
  }

  // Generic webpage / plain-text content-hash delta.
  const { document } = parseHTML(text);
  const rawTitle = collapseWs(document.title || "", 120);
  const host = URL.canParse(url) ? new URL(url).host : url;
  const pageTitle = rawTitle || host || url;
  pruneWebDocument(document);
  const mainEl = document.querySelector("main, article");
  const chosen =
    collapseWs(mainEl?.textContent || "") ||
    collapseWs(document.body?.textContent || "") ||
    collapseWs(document.documentElement?.textContent || "");
  const plain = collapseWs(chosen, 400);
  const volatile =
    plain.endsWith("…") &&
    (VOLATILE_AGE_RE.test(plain) || VOLATILE_COUNTER_RE.test(plain));
  VOLATILE_AGE_RE.lastIndex = 0;
  VOLATILE_COUNTER_RE.lastIndex = 0;
  const fpPlain = volatile
    ? collapseWs(normalizeFingerprint(plain.slice(0, -1)), 340)
    : plain;
  const fpText = normalizeFingerprint(`${pageTitle}\n${fpPlain}`) || plain;
  const digest = sha(fpText);
  return {
    title: pageTitle,
    items: [
      {
        id: `page-${digest}`,
        title: pageTitle,
        link: url,
        summary: plain,
        published: "",
      },
    ],
    sourceType: "html",
  };
}

export { extractArticleText, MAX_EXTRACTED_TEXT_CHARS } from "./webExtract.ts";
