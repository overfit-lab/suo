import { parseHTML } from "linkedom";

const IGNORED_TAGS = new Set([
  "script",
  "style",
  "noscript",
  "template",
  "svg",
  "head",
  "iframe",
  "canvas",
]);

const BLOCK_CONTAINERS = new Set([
  "div",
  "section",
  "article",
  "main",
  "header",
  "footer",
  "nav",
  "aside",
  "figure",
  "figcaption",
  "details",
  "summary",
  "dl",
  "dt",
  "dd",
]);

type ListContext = { ordered: boolean; index: number };

function collapseWs(text: string, limit?: number) {
  const cleaned = text.replace(/\s+/g, " ").trim();
  if (limit !== undefined && cleaned.length > limit)
    return cleaned.slice(0, Math.max(1, limit - 1)).trimEnd() + "…";
  return cleaned;
}

export function decodeHtmlEntities(raw: string) {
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
  if (!text.includes("<")) return collapseWs(decodeHtmlEntities(text), limit);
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

function resolveHttpUrl(raw: string | null, baseUrl: URL): string | undefined {
  if (!raw || !URL.canParse(raw, baseUrl)) return undefined;
  const target = new URL(raw, baseUrl);
  return /^https?:$/.test(target.protocol) ? target.href : undefined;
}

function wrapInlineCode(text: string): string {
  const longest = Math.max(
    0,
    ...(text.match(/`+/g) ?? []).map((match) => match.length),
  );
  const fence = "`".repeat(longest + 1);
  const needsSpace = text.startsWith("`") || text.endsWith("`");
  return needsSpace ? `${fence} ${text} ${fence}` : `${fence}${text}${fence}`;
}

function renderFence(code: string, lang: string): string {
  const longest = Math.max(
    2,
    ...(code.match(/`+/g) ?? []).map((match) => match.length),
  );
  const fence = "`".repeat(longest + 1);
  const body = code.replace(/\r\n?/g, "\n").replace(/\n$/, "");
  return `\n\n${fence}${lang}\n${body}\n${fence}\n\n`;
}

function renderTable(table: any, baseUrl: URL): string {
  const rows: string[][] = [];
  const trs = table.querySelectorAll("tr");
  for (const tr of trs) {
    if (tr.closest("table") !== table) continue;
    const cells: string[] = [];
    for (const cell of tr.children) {
      const tag = cell.tagName?.toLowerCase();
      if (tag !== "th" && tag !== "td") continue;
      const content = renderChildren(cell, baseUrl, [], false)
        .replace(/\s*\n\s*/g, " ")
        .replace(/\s+/g, " ")
        .replace(/\|/g, "\\|")
        .trim();
      cells.push(content);
    }
    if (cells.length) rows.push(cells);
  }
  if (!rows.length) return "";
  const width = Math.max(...rows.map((row) => row.length));
  const pad = (row: string[]) =>
    `| ${Array.from({ length: width }, (_, i) => row[i] ?? "").join(" | ")} |`;
  const sep = `| ${Array.from({ length: width }, () => "---").join(" | ")} |`;
  const lines = [pad(rows[0]), sep, ...rows.slice(1).map(pad)];
  return `\n\n${lines.join("\n")}\n\n`;
}

function renderChildren(
  node: any,
  baseUrl: URL,
  lists: ListContext[],
  inPre: boolean,
): string {
  let out = "";
  for (const child of node.childNodes ?? []) {
    out += renderNode(child, baseUrl, lists, inPre);
  }
  return out;
}

function renderNode(
  node: any,
  baseUrl: URL,
  lists: ListContext[],
  inPre: boolean,
): string {
  if (!node) return "";
  if (node.nodeType === 3) {
    const raw = String(node.nodeValue ?? "");
    return inPre ? raw : raw.replace(/\s+/g, " ");
  }
  if (node.nodeType !== 1) return "";

  const tag = String(node.tagName ?? "").toLowerCase();
  if (IGNORED_TAGS.has(tag)) return "";
  if (
    node.hasAttribute?.("hidden") ||
    node.getAttribute?.("aria-hidden") === "true"
  ) {
    return "";
  }

  if (tag === "br") return "\n";
  if (tag === "hr") return "\n\n---\n\n";

  if (/^h[1-6]$/.test(tag)) {
    const level = Number(tag[1]);
    const content = renderChildren(node, baseUrl, lists, false)
      .replace(/\s+/g, " ")
      .trim();
    return content ? `\n\n${"#".repeat(level)} ${content}\n\n` : "";
  }

  if (tag === "pre") {
    const codeEl = node.querySelector?.("code");
    const className =
      `${codeEl?.getAttribute?.("class") ?? ""} ${node.getAttribute?.("class") ?? ""}`;
    const lang = className.match(/\blanguage-([\w.+#-]+)/i)?.[1] ?? "";
    const raw = String((codeEl ?? node).textContent ?? "");
    return raw ? renderFence(raw, lang) : "";
  }

  if (tag === "code") {
    const text = String(node.textContent ?? "");
    if (!text) return "";
    return inPre ? text : wrapInlineCode(text.replace(/\s+/g, " "));
  }

  if (tag === "strong" || tag === "b") {
    const inner = renderChildren(node, baseUrl, lists, inPre).trim();
    return inner ? `**${inner}**` : "";
  }

  if (tag === "em" || tag === "i") {
    const inner = renderChildren(node, baseUrl, lists, inPre).trim();
    return inner ? `*${inner}*` : "";
  }

  if (tag === "del" || tag === "s") {
    const inner = renderChildren(node, baseUrl, lists, inPre).trim();
    return inner ? `~~${inner}~~` : "";
  }

  if (tag === "a") {
    const label = renderChildren(node, baseUrl, lists, inPre)
      .replace(/\s+/g, " ")
      .trim();
    const href = resolveHttpUrl(node.getAttribute?.("href") ?? null, baseUrl);
    if (!href) return label;
    if (!label || label === href) return href;
    return `[${label}](${href})`;
  }

  if (tag === "img") {
    const alt = String(node.getAttribute?.("alt") ?? "")
      .replace(/\s+/g, " ")
      .trim();
    const src = resolveHttpUrl(node.getAttribute?.("src") ?? null, baseUrl);
    return alt && src ? `![${alt}](${src})` : "";
  }

  if (tag === "ul" || tag === "ol") {
    const nextLists = [...lists, { ordered: tag === "ol", index: 1 }];
    let inner = "";
    for (const child of node.childNodes ?? []) {
      if (child.nodeType === 3 && !String(child.nodeValue ?? "").trim()) {
        continue;
      }
      inner += renderNode(child, baseUrl, nextLists, false);
    }
    if (!inner.trim()) return "";
    return lists.length === 0 ? `\n\n${inner.trim()}\n\n` : `\n${inner}`;
  }

  if (tag === "li") {
    const current = lists.at(-1);
    const marker = current?.ordered ? `${current.index++}. ` : "- ";
    const indent = "  ".repeat(Math.max(0, lists.length - 1));
    const inner = renderChildren(node, baseUrl, lists, false)
      .replace(/\n{3,}/g, "\n\n")
      .trim();
    if (!inner) return "";
    return `${indent}${marker}${inner}\n`;
  }

  if (tag === "blockquote") {
    const inner = normalizeMarkdown(
      renderChildren(node, baseUrl, lists, false),
    );
    if (!inner) return "";
    const quoted = inner
      .split("\n")
      .map((line) => (line ? `> ${line}` : ">"))
      .join("\n");
    return `\n\n${quoted}\n\n`;
  }

  if (tag === "table") {
    return renderTable(node, baseUrl);
  }

  if (tag === "p") {
    const inner = renderChildren(node, baseUrl, lists, false).trim();
    return inner ? `\n\n${inner}\n\n` : "";
  }

  const inner = renderChildren(node, baseUrl, lists, inPre);
  if (BLOCK_CONTAINERS.has(tag)) {
    const trimmed = inner.trim();
    return trimmed ? `\n${trimmed}\n` : "";
  }
  return inner;
}

function normalizeMarkdown(raw: string): string {
  return raw
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/g, ""))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function htmlToMarkdown(root: any, baseUrl: URL): string {
  if (!root) return "";
  return normalizeMarkdown(renderNode(root, baseUrl, [], false));
}
