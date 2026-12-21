import { createHash } from "node:crypto";
import { parseHTML } from "linkedom";
import type { FeedSourceType } from "../contracts/feed.ts";

export const MAX_ITEMS_PER_FEED = 40;
export const MAX_EXTRACTED_TEXT_CHARS = 36_000;

export interface ParsedFeedItem {
  id: string;
  title: string;
  link: string;
  summary: string;
  published: string;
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
const CHROME_TOKENS = new Set([
  "sponsor",
  "sponsored",
  "sponsors",
  "sponsorship",
  "ad",
  "ads",
  "advert",
  "advertisement",
  "advertising",
  "adslot",
  "bannerad",
  "promo",
  "promoted",
  "cookie",
  "cookies",
  "consent",
  "gdpr",
  "newsletter",
  "hiring",
  "jobboard",
]);
const CHROME_PAIRS = new Set([
  "job:board",
  "job:slot",
  "hiring:banner",
  "hiring:slot",
  "cookie:banner",
  "ad:slot",
  "ad:banner",
  "sponsor:slot",
  "sponsor:card",
  "sponsor:banner",
]);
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

function xmlTagText(xml: string, tags: string[]) {
  for (const tag of tags) {
    const escaped = tag.replace(":", "\\:");
    const match = new RegExp(
      `<(?:[\\w-]+:)?${escaped}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/(?:[\\w-]+:)?${escaped}>`,
      "i",
    ).exec(xml);
    if (match?.[1]?.trim()) return decodeEntities(match[1].trim());
  }
  return "";
}

function atomLink(entryXml: string, fallback: string) {
  const links = [...entryXml.matchAll(/<link\b([^>]*?)(?:\/>|>([\s\S]*?)<\/link>)/gi)];
  let firstHref = "";
  for (const match of links) {
    const attrs = match[1] ?? "";
    const href =
      /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs)?.[1] ??
      /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs)?.[2] ??
      match[2]?.trim() ??
      "";
    if (!href) continue;
    const rel =
      /\brel\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs)?.[1] ??
      /\brel\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs)?.[2] ??
      "alternate";
    if (rel.toLowerCase() === "alternate") return decodeEntities(href);
    if (!firstHref) firstHref = decodeEntities(href);
  }
  return firstHref || fallback;
}

function hasChromeTokens(value: string) {
  const tokens = value.toLowerCase().match(/[a-z0-9]+/g);
  if (!tokens?.length) return false;
  if (tokens.some((tok) => CHROME_TOKENS.has(tok))) return true;
  for (let i = 0; i < tokens.length - 1; i++) {
    if (CHROME_PAIRS.has(`${tokens[i]}:${tokens[i + 1]}`)) return true;
  }
  return false;
}

function pruneWebDocument(document: any) {
  for (const el of document.querySelectorAll(
    "script,style,noscript,svg,template,head,[hidden],[aria-hidden='true'],[inert],[data-nosnippet]",
  ))
    el.remove();
  for (const el of document.querySelectorAll(
    "nav,header,footer,aside,dialog,form,[role='navigation'],[role='banner'],[role='contentinfo'],[role='complementary'],[role='dialog'],[role='search'],[role='menubar'],[role='menu'],[role='toolbar'],[role='status'],[role='timer'],[role='marquee']",
  ))
    el.remove();
  for (const el of document.querySelectorAll("[id],[class],[aria-label],[data-testid],[data-component],[data-section]")) {
    const tag = String(el.tagName || "").toLowerCase();
    if (tag === "html" || tag === "body" || tag === "main") continue;
    const combined = [
      el.getAttribute("id"),
      el.getAttribute("class"),
      el.getAttribute("aria-label"),
      el.getAttribute("data-testid"),
      el.getAttribute("data-component"),
      el.getAttribute("data-section"),
    ]
      .filter(Boolean)
      .join(" ");
    if (combined && hasChromeTokens(combined)) el.remove();
  }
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
): ParsedFeed {
  const text = rawBytes.toString("utf8").trim();
  if (!text) return { title: "", items: [], sourceType: "html" };

  // 1. JSON Feed 1.0 / 1.1
  if (text.startsWith("{") || contentType.toLowerCase().includes("json")) {
    try {
      const doc = JSON.parse(text);
      if (doc && typeof doc === "object" && Array.isArray(doc.items)) {
        const title = String(doc.title || "").trim().slice(0, 120);
        const items: ParsedFeedItem[] = [];
        for (const entry of doc.items.slice(0, MAX_ITEMS_PER_FEED)) {
          if (!entry || typeof entry !== "object") continue;
          const et = String(entry.title || "").trim().slice(0, 200);
          const el = String(entry.url || entry.external_url || url).trim();
          const es = stripHtml(
            entry.summary || entry.content_text || entry.content_html || "",
            400,
          );
          const ep = String(
            entry.date_published || entry.date_modified || "",
          ).trim();
          const eid =
            String(entry.id || "").trim() || sha(`${et}|${el}|${es.slice(0, 120)}`);
          if (et || es) {
            items.push({
              id: eid,
              title: et || es.slice(0, 80),
              link: el,
              summary: es,
              published: ep,
            });
          }
        }
        return { title, items, sourceType: "json" };
      }
    } catch {
      // Fall through to XML / HTML parsing.
    }
  }

  // 2. RSS 2.0 / RDF & Atom 1.0
  const head = text.slice(0, 500).toLowerCase();
  if (
    text.startsWith("<") &&
    (head.includes("<rss") ||
      head.includes("<rdf:rdf") ||
      head.includes("<feed") ||
      head.includes("<?xml"))
  ) {
    if (/<(?:rss|rdf:rdf)\b/i.test(text.slice(0, 800))) {
      const headerPart = text.split(/<item\b/i)[0] ?? "";
      const feedTitle = stripHtml(xmlTagText(headerPart, ["title"]), 120);
      const items: ParsedFeedItem[] = [];
      for (const match of text.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)) {
        const block = match[1];
        const et = stripHtml(xmlTagText(block, ["title"]), 200);
        const el = xmlTagText(block, ["link"]) || url;
        const es = stripHtml(
          xmlTagText(block, ["description", "encoded"]),
          400,
        );
        const ep = xmlTagText(block, ["pubDate", "date"]);
        const eid =
          xmlTagText(block, ["guid"]) || sha(`${et}|${el}|${es.slice(0, 120)}`);
        if (et || es) {
          items.push({
            id: eid,
            title: et || es.slice(0, 80),
            link: el,
            summary: es,
            published: ep,
          });
        }
        if (items.length >= MAX_ITEMS_PER_FEED) break;
      }
      return { title: feedTitle, items, sourceType: "rss" };
    }
    if (/<feed\b/i.test(text.slice(0, 800))) {
      const headerPart = text.split(/<entry\b/i)[0] ?? "";
      const feedTitle = stripHtml(xmlTagText(headerPart, ["title"]), 120);
      const items: ParsedFeedItem[] = [];
      for (const match of text.matchAll(/<entry\b[^>]*>([\s\S]*?)<\/entry>/gi)) {
        const block = match[1];
        const et = stripHtml(xmlTagText(block, ["title"]), 200);
        const el = atomLink(block, url);
        const es = stripHtml(xmlTagText(block, ["summary", "content"]), 400);
        const ep = xmlTagText(block, ["updated", "published"]);
        const eid =
          xmlTagText(block, ["id"]) || sha(`${et}|${el}|${es.slice(0, 120)}`);
        if (et || es) {
          items.push({
            id: eid,
            title: et || es.slice(0, 80),
            link: el,
            summary: es,
            published: ep,
          });
        }
        if (items.length >= MAX_ITEMS_PER_FEED) break;
      }
      return { title: feedTitle, items, sourceType: "atom" };
    }
  }

  // 3. Generic webpage / plain-text content-hash delta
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
  const fpPlain =
    plain.endsWith("…") &&
    (VOLATILE_AGE_RE.test(plain) || VOLATILE_COUNTER_RE.test(plain))
      ? collapseWs(normalizeFingerprint(plain.slice(0, -1)), 340)
      : plain;
  VOLATILE_AGE_RE.lastIndex = 0;
  VOLATILE_COUNTER_RE.lastIndex = 0;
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

export function extractArticleText(
  rawBytes: Buffer,
  contentType: string,
  charset = "utf-8",
): { text: string; capped: boolean } {
  let decoded: string;
  try {
    decoded = new TextDecoder(charset).decode(rawBytes);
  } catch {
    decoded = rawBytes.toString("utf8");
  }
  const mime = contentType.split(";")[0].trim().toLowerCase();
  let text = decoded;
  if (
    mime === "text/html" ||
    mime === "application/xhtml+xml" ||
    mime === "text/xml" ||
    mime === "application/xml"
  ) {
    const { document } = parseHTML(decoded);
    pruneWebDocument(document);
    for (const el of document.querySelectorAll(
      "article,blockquote,br,dd,details,div,dl,dt,figcaption,figure,h1,h2,h3,h4,h5,h6,hr,li,main,ol,p,pre,section,summary,table,tr,ul",
    ))
      el.append("\n\n");
    const root =
      document.querySelector("main, article") ??
      document.body ??
      document.documentElement;
    text = root?.textContent ?? "";
  }
  const cleaned = text
    .replace(CTRL_CHARS_RE, "")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t\xa0]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (cleaned.length > MAX_EXTRACTED_TEXT_CHARS) {
    return { text: cleaned.slice(0, MAX_EXTRACTED_TEXT_CHARS), capped: true };
  }
  return { text: cleaned, capped: false };
}
