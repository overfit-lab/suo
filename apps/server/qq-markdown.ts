import { chunkText, QQ_TEXT_LIMIT } from "./qq-chunk.ts";
import type { QqFormat } from "./qq-types.ts";

export type QqMessagePlan = {
  format: QqFormat;
  chunks: string[];
};

const fencedCode = /^[ \t]*(```|~~~)/m;
const tableRow = /^\s*\|?[ \t]*:?-{3,}:?[ \t]*(\|[ \t]*:?-{3,}:?[ \t]*)+\|?\s*$/m;
const markdownSyntax = [
  /^#{1,6}[ \t]+\S/m,
  /^[ \t]*([-*+]|\d+\.)[ \t]+\S/m,
  /^[ \t]*>[ \t]?\S/m,
  /^[ \t]*([-*_])([ \t]*\1){2,}[ \t]*$/m,
  /\*\*[^*\n]+\*\*|__[^_\n]+__|~~[^~\n]+~~/,
  /\[[^\]\n]+\]\([^)\s]+\)/,
];

/**
 * QQ 自定义 Markdown 支持标题、列表、引用、链接等基础语法，
 * 不支持代码块与表格。结构不受支持时整条消息回落为纯文本。
 */
export function hasQqMarkdown(text: string): boolean {
  if (fencedCode.test(text) || tableRow.test(text)) return false;
  return markdownSyntax.some((pattern) => pattern.test(text));
}

/** 去掉无法用 QQ Markdown 表达的部分后仍适合按 Markdown 发送。 */
export function planQqMessage(
  text: string,
  options: { markdown?: boolean; limit?: number } = {},
): QqMessagePlan {
  const limit = options.limit ?? QQ_TEXT_LIMIT;
  if (options.markdown !== false && hasQqMarkdown(text))
    return { format: "markdown", chunks: chunkMarkdown(text, limit) };
  return { format: "text", chunks: chunkText(text, limit) };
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

function pickCut(chars: string[], start: number, limit: number): number {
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
        if (balanced(candidate)) return index;
      }
    }
  }
  return limit;
}

/**
 * Split Markdown into QQ messages at paragraph, line or sentence boundaries,
 * keeping each chunk within the limit and avoiding splits inside inline code
 * or links. Concatenating the chunks reproduces the original text.
 */
export function chunkMarkdown(text: string, limit = QQ_TEXT_LIMIT): string[] {
  if (!text) return [];
  if (!Number.isInteger(limit) || limit < 1)
    throw new Error("limit must be a positive integer");
  const chars = Array.from(text);
  if (chars.length <= limit) return [text];
  const chunks: string[] = [];
  let start = 0;
  while (start < chars.length) {
    const end =
      chars.length - start <= limit
        ? chars.length
        : start + pickCut(chars, start, limit);
    const chunk = chars.slice(start, end).join("");
    if (chunk) chunks.push(chunk);
    start = end;
  }
  return chunks;
}
