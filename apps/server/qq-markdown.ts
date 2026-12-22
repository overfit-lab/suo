import { chunkText, QQ_TEXT_LIMIT, splitChunks } from "./qq-chunk.ts";
import type { QqFormat } from "./qq-types.ts";

type QqMessagePlan = {
  format: QqFormat;
  chunks: string[];
};

const zeroWidthSpace = "\u200B";

const tableDelimiter =
  /^[ \t]*\|?[ \t]*:?-{3,}:?[ \t]*(?:\|[ \t]*:?-{3,}:?[ \t]*)+\|?[ \t]*$/m;
const lineFence = /^[ \t]*(`{3,}|~{3,})[ \t]*(.*)$/;
const lineFenceClose = /^[ \t]*(`{3,}|~{3,})[ \t]*$/;
const lineHeading = /^(#{1,6})[ \t]+(.*)$/;
const lineList = /^([ \t]*)([-*+]|\d+[.)])[ \t]+(.*)$/;
const lineQuote = /^[ \t]*>[ \t]?(.*)$/;
const lineRule = /^[ \t]*([-*_])([ \t]*\1){2,}[ \t]*$/;
const listLine = /^[ \t]*(?:[-*+]|\d+[.)])[ \t]/;

const markdownSyntax = [
  /^[ \t]*(?:`{3,}|~{3,})/m,
  tableDelimiter,
  /^#{1,6}[ \t]+\S/m,
  /^[ \t]*(?:[-*+]|\d+[.)])[ \t]+\S/m,
  /^[ \t]*>/m,
  /^[ \t]*([-*_])([ \t]*\1){2,}[ \t]*$/m,
  /[*_~]{2,}[^*_~\n]+[*_~]{2,}/,
  /(^|[^\w*])\*[^*\s][^*\n]*\*(?=$|[^\w*])/m,
  /(^|[^_\w])_[^_\s][^_\n]*_(?=$|[^\w])/m,
  /!?\[[^\]\n]+\]\([^)\s]+\)/,
  /<https?:\/\/[^>\s]+>/,
  /`[^`\n]+`/,
];

/** 判断文本是否含有 Markdown 结构，用于决定是否按 Markdown 发送。 */
export function hasMarkdownSyntax(text: string): boolean {
  return markdownSyntax.some((pattern) => pattern.test(text));
}

function normalizeInline(text: string): string {
  return text
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/(`+)([^`\n]+?)\1/g, (_match, _ticks: string, code: string) => {
      if (
        code.length >= 2 &&
        code.startsWith(" ") &&
        code.endsWith(" ") &&
        code.trim()
      )
        return code.slice(1, -1);
      return code;
    });
}

function splitTableRow(line: string): string[] {
  let text = line.trim();
  if (text.startsWith("|")) text = text.slice(1);
  if (text.endsWith("|") && !text.endsWith("\\|")) text = text.slice(0, -1);
  const cells: string[] = [];
  let current = "";
  let code = false;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (char === "\\" && text[index + 1] === "|") {
      current += "|";
      index++;
      continue;
    }
    if (char === "`") code = !code;
    if (char === "|" && !code) {
      cells.push(current.trim());
      current = "";
      continue;
    }
    current += char;
  }
  cells.push(current.trim());
  return cells;
}

function isTableDelimiter(line: string): boolean {
  if (!line.includes("|")) return false;
  const cells = splitTableRow(line);
  return (
    cells.length > 0 && cells.every((cell) => /^:?-{3,}:?$/.test(cell))
  );
}

function isTableStart(lines: string[], index: number): boolean {
  const next = lines[index + 1];
  if (!next || !lines[index].includes("|") || !isTableDelimiter(next))
    return false;
  return splitTableRow(lines[index]).length === splitTableRow(next).length;
}

function compactCell(cell: string): string {
  return normalizeInline(cell).replace(/\s+/g, " ").trim();
}

function boldLabel(label: string): string {
  return /[*_~`]/.test(label) ? label : `**${label}**`;
}

/** QQ 自定义 Markdown 不支持表格，将每行转成带列名的列表项。 */
function tableRowsToLines(header: string[], rows: string[][]): string[] {
  const labels = header.map(compactCell);
  if (!rows.length) {
    const text = labels.filter(Boolean).join(" · ");
    return text ? [`- ${text}`] : [];
  }
  const lines: string[] = [];
  for (const row of rows) {
    const parts: string[] = [];
    for (let index = 0; index < labels.length; index++) {
      const value = compactCell(row[index] ?? "");
      if (!value) continue;
      const label = labels[index];
      parts.push(label ? `${boldLabel(label)}：${value}` : value);
    }
    if (parts.length) lines.push(`- ${parts.join("；")}`);
  }
  return lines;
}

const codeLineStarts = [
  /^[ \t]*#{1,6}(?:[ \t]|$)/,
  /^[ \t]*(?:[-*+]|\d+[.)])[ \t]/,
  /^[ \t]*>/,
  /^[ \t]*(?:`{3,}|~{3,})/,
  /^[ \t]*\|/,
  /^[ \t]*([-*_])([ \t]*\1){2,}[ \t]*$/,
  /^[ \t]*(?:\*\*|__|~~)/,
];

function neutralizeCodeLine(line: string): string {
  return codeLineStarts.some((pattern) => pattern.test(line))
    ? zeroWidthSpace + line
    : line;
}

function parseFence(line: string) {
  const match = line.match(lineFence);
  if (!match) return null;
  if (match[1][0] === "`" && match[2].includes("`")) return null;
  return { marker: match[1], language: match[2].trim() };
}

function normalizeListIndent(indent: string): string {
  const width = indent.replace(/\t/g, "  ").length;
  if (width === 0) return "";
  return " ".repeat(width < 4 ? 4 : width);
}

/**
 * 把通用 Markdown 转成 QQ 自定义 Markdown 可渲染的内容：
 * 保留标题、加粗、斜体、删除线、列表、引用、链接和分割线；
 * 代码块改为引用块，表格改为列表，行内代码去掉反引号。
 */
export function toQqMarkdown(text: string): string {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const out: string[] = [];

  const ensureBlank = () => {
    if (out.length && out[out.length - 1] !== "") out.push("");
  };
  const pushList = (line: string) => {
    if (out.length && out[out.length - 1] !== "") {
      if (!listLine.test(out[out.length - 1])) out.push("");
    }
    out.push(line);
  };
  const pushQuote = (line: string) => {
    if (
      out.length &&
      out[out.length - 1] !== "" &&
      !out[out.length - 1].startsWith(">")
    )
      out.push("");
    out.push(line);
  };
  const pushParagraph = (line: string) => {
    const previous = out[out.length - 1];
    if (
      previous &&
      (listLine.test(previous) ||
        previous.startsWith(">") ||
        previous === "***")
    )
      out.push("");
    out.push(line);
  };

  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    if (!line.trim()) {
      if (out.length && out[out.length - 1] !== "") out.push("");
      continue;
    }

    const fence = parseFence(line);
    if (fence) {
      const code: string[] = [];
      let cursor = index + 1;
      while (cursor < lines.length) {
        const close = lines[cursor].match(lineFenceClose);
        if (
          close &&
          close[1][0] === fence.marker[0] &&
          close[1].length >= fence.marker.length
        ) {
          cursor++;
          break;
        }
        code.push(lines[cursor]);
        cursor++;
      }
      index = cursor - 1;
      if (code.length) {
        ensureBlank();
        const language = normalizeInline(
          fence.language.split(/\s+/)[0] || "",
        ).trim();
        if (language) out.push(`**代码（${language}）**`);
        for (const codeLine of code)
          pushQuote(codeLine ? `> ${neutralizeCodeLine(codeLine)}` : ">");
      }
      continue;
    }

    if (isTableStart(lines, index)) {
      const header = splitTableRow(lines[index]);
      const rows: string[][] = [];
      let cursor = index + 2;
      while (
        cursor < lines.length &&
        lines[cursor].trim() &&
        lines[cursor].includes("|")
      ) {
        rows.push(splitTableRow(lines[cursor]));
        cursor++;
      }
      index = cursor - 1;
      for (const row of tableRowsToLines(header, rows)) pushList(row);
      continue;
    }

    const heading = line.match(lineHeading);
    if (heading) {
      ensureBlank();
      out.push(`${heading[1]} ${normalizeInline(heading[2])}`.trimEnd());
      continue;
    }

    if (lineRule.test(line)) {
      ensureBlank();
      out.push("***");
      continue;
    }

    const quote = line.match(lineQuote);
    if (quote) {
      pushQuote(quote[1] ? `> ${normalizeInline(quote[1])}` : ">");
      continue;
    }

    const item = line.match(lineList);
    if (item) {
      const indent = normalizeListIndent(item[1]);
      const marker = /^\d/.test(item[2]) ? item[2].replace(")", ".") : "-";
      const content = normalizeInline(item[3]).replace(
        /^\[([ xX])\][ \t]+/,
        (_match, mark: string) => (mark.toLowerCase() === "x" ? "☑ " : "☐ "),
      );
      pushList(`${indent}${marker} ${content}`.trimEnd());
      continue;
    }

    pushParagraph(normalizeInline(line));
  }

  while (out.length && out[out.length - 1] === "") out.pop();
  return out.join("\n");
}

function stripInlineMarkdown(line: string): string {
  return line
    .replace(
      /!\[([^\]\n]*)\]\(([^)\s]+)\)/g,
      (_match, alt: string, url: string) => (alt ? `${alt}（${url}）` : url),
    )
    .replace(
      /\[([^\]\n]+)\]\(([^)\s]+)\)/g,
      (_match, label: string, url: string) =>
        label === url ? url : `${label}（${url}）`,
    )
    .replace(/<(https?:\/\/[^>\s]+)>/g, "$1")
    .replace(/\*\*\*([^*\n]+)\*\*\*/g, "$1")
    .replace(/\*\*([^*\n]+)\*\*/g, "$1")
    .replace(/__([^_\n]+)__/g, "$1")
    .replace(/~~([^~\n]+)~~/g, "$1")
    .replace(/(^|[^\w*])\*([^*\s][^*\n]*?)\*(?=$|[^\w*])/g, "$1$2")
    .replace(/(^|[^_\w])_([^_\s][^_\n]*?)_(?=$|[^\w])/g, "$1$2");
}

/** 平台拒绝 Markdown 时使用的可读纯文本排版。 */
export function toQqPlainText(text: string): string {
  const lines = text.replace(/\r\n?/g, "\n").replace(/\u200B/g, "").split("\n");
  const out: string[] = [];
  for (const line of lines) {
    if (lineRule.test(line)) {
      out.push("———");
      continue;
    }
    const heading = line.match(lineHeading);
    if (heading) {
      out.push(stripInlineMarkdown(heading[2]).trim());
      continue;
    }
    const quote = line.match(lineQuote);
    if (quote) {
      out.push(stripInlineMarkdown(quote[1]).trimEnd());
      continue;
    }
    const item = line.match(lineList);
    if (item) {
      const marker = /^\d/.test(item[2]) ? item[2].replace(")", ".") : "•";
      out.push(
        `${item[1]}${marker} ${stripInlineMarkdown(item[3])}`.trimEnd(),
      );
      continue;
    }
    out.push(stripInlineMarkdown(line));
  }
  return out.join("\n");
}

/** 按 QQ 支持范围转换后分段发送；平台拒绝 Markdown 时由发送层改为文字。 */
export function planQqMessage(
  text: string,
  options: { markdown?: boolean; limit?: number } = {},
): QqMessagePlan {
  const limit = options.limit ?? QQ_TEXT_LIMIT;
  if (options.markdown === false || !hasMarkdownSyntax(text))
    return { format: "text", chunks: chunkText(text, limit) };
  const normalized = toQqMarkdown(text);
  if (!hasMarkdownSyntax(normalized))
    return { format: "text", chunks: chunkText(normalized, limit) };
  return { format: "markdown", chunks: chunkMarkdown(normalized, limit) };
}

function balanced(window: string): boolean {
  let code = false;
  let brackets = 0;
  let links = 0;
  for (let i = 0; i < window.length; i++) {
    const char = window[i];
    if (char === "\\") {
      i++;
      continue;
    }
    if (char === "`") code = !code;
    else if (!code && char === "[") brackets++;
    else if (!code && char === "]") brackets = Math.max(0, brackets - 1);
    else if (!code && char === "(" && window[i - 1] === "]") links++;
    else if (!code && char === ")") links = Math.max(0, links - 1);
  }
  return !code && brackets === 0 && links === 0;
}

function pickCut(chars: string[], start: number, end: number): number {
  const limit = end - start;
  const floor = Math.max(1, Math.floor(limit * 0.6));
  const tiers: ((index: number) => boolean)[] = [
    (index) =>
      chars[start + index - 2] === "\n" && chars[start + index - 1] === "\n",
    (index) => chars[start + index - 1] === "\n",
    (index) => "。！？；.!?;".includes(chars[start + index - 1]),
    (index) => " \t".includes(chars[start + index - 1]),
  ];
  for (const min of [floor, 1]) {
    for (const match of tiers) {
      for (let index = limit; index > min; index--) {
        if (!match(index)) continue;
        const candidate = chars.slice(start, start + index).join("");
        if (balanced(candidate)) return start + index;
      }
    }
  }
  return end;
}

/**
 * Split Markdown into QQ messages at paragraph, line or sentence boundaries,
 * keeping each chunk within the limit and avoiding splits inside inline code
 * or links. Concatenating the chunks reproduces the original text.
 */
export function chunkMarkdown(text: string, limit = QQ_TEXT_LIMIT): string[] {
  return splitChunks(text, limit, pickCut);
}
