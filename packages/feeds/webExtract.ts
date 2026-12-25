import { parseHTML } from "linkedom";

const CTRL_CHARS_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g;
export const MAX_EXTRACTED_TEXT_CHARS = 36_000;

const CHROME_TOKENS = new Set([
  "sponsor",
  "sponsored",
  "sponsors",
  "sponsorship",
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
  "ad:unit",
  "sponsor:slot",
  "sponsor:card",
  "sponsor:banner",
]);

function hasChromeTokens(value: string) {
  const tokens = value.toLowerCase().match(/[a-z0-9]+/g);
  if (!tokens?.length) return false;
  if (tokens.some((tok) => CHROME_TOKENS.has(tok))) return true;
  for (let i = 0; i < tokens.length - 1; i++) {
    if (CHROME_PAIRS.has(`${tokens[i]}:${tokens[i + 1]}`)) return true;
  }
  return false;
}

function insideMainContent(el: any) {
  let cursor = el?.parentElement;
  while (cursor) {
    const tag = String(cursor.tagName || "").toLowerCase();
    if (tag === "article" || tag === "main") return true;
    cursor = cursor.parentElement;
  }
  return false;
}

export function decodeTextBytes(rawBytes: Buffer, charset = "utf-8"): string {
  try {
    return new TextDecoder(charset).decode(rawBytes);
  } catch {
    return rawBytes.toString("utf8");
  }
}

export function pruneWebDocument(document: any) {
  for (const el of document.querySelectorAll(
    "script,style,noscript,svg,template,head,[hidden],[aria-hidden='true'],[inert],[data-nosnippet]",
  ))
    el.remove();
  for (const el of document.querySelectorAll(
    "nav,aside,dialog,form,[role='navigation'],[role='banner'],[role='contentinfo'],[role='complementary'],[role='dialog'],[role='search'],[role='menubar'],[role='menu'],[role='toolbar'],[role='status'],[role='timer'],[role='marquee']",
  ))
    el.remove();
  // Remove page-level header/footer chrome while preserving <article><header>/<footer>.
  for (const el of document.querySelectorAll("header,footer")) {
    if (!insideMainContent(el)) el.remove();
  }
  for (const el of document.querySelectorAll(
    "[id],[class],[aria-label],[data-testid],[data-component],[data-section]",
  )) {
    const tag = String(el.tagName || "").toLowerCase();
    if (tag === "html" || tag === "body" || tag === "main" || tag === "article")
      continue;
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

export function extractArticleText(
  rawBytes: Buffer,
  contentType: string,
  charset = "utf-8",
): { text: string; capped: boolean } {
  const decoded = decodeTextBytes(rawBytes, charset);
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
