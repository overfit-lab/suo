import { chunkText, QQ_TEXT_LIMIT, splitChunks } from "./qq-chunk.ts";
import type { QqFormat } from "./qq-types.ts";

type QqMessagePlan = {
  format: QqFormat;
  chunks: string[];
};

/** 按格式决定分段方式：Markdown 消息在行内语法与代码块安全的边界处切分，文字消息按普通边界切分。 */
export function planQqMessage(
  text: string,
  options: { format: QqFormat; limit?: number },
): QqMessagePlan {
  const limit = options.limit ?? QQ_TEXT_LIMIT;
  return options.format === "markdown"
    ? { format: "markdown", chunks: chunkMarkdown(text, limit) }
    : { format: "text", chunks: chunkText(text, limit) };
}

/**
 * Single O(N) forward scan computing whether each prefix length `1..limit`
 * ends outside inline code, fenced code blocks, and Markdown links.
 */
function computeSafeCuts(chars: string[], start: number, limit: number): Uint8Array {
  const safe = new Uint8Array(limit + 1);
  let inlineCode = false;
  let fenced = false;
  let brackets = 0;
  let links = 0;
  for (let i = 0; i < limit; i++) {
    const ch = chars[start + i];
    const atLineStart = i === 0 || chars[start + i - 1] === "\n";
    if (
      !inlineCode &&
      atLineStart &&
      ch === "`" &&
      i + 2 < limit &&
      chars[start + i + 1] === "`" &&
      chars[start + i + 2] === "`"
    ) {
      fenced = !fenced;
      safe[i + 1] = 0;
      safe[i + 2] = 0;
      safe[i + 3] = !fenced && brackets === 0 && links === 0 ? 1 : 0;
      i += 2;
      continue;
    }
    if (!fenced) {
      if (ch === "\\" && i + 1 < limit) {
        safe[i + 1] = 0;
        i++;
        safe[i + 1] = !inlineCode && brackets === 0 && links === 0 ? 1 : 0;
        continue;
      }
      if (ch === "`") inlineCode = !inlineCode;
      else if (!inlineCode && ch === "[") brackets++;
      else if (!inlineCode && ch === "]") brackets = Math.max(0, brackets - 1);
      else if (
        !inlineCode &&
        ch === "(" &&
        i > 0 &&
        chars[start + i - 1] === "]"
      )
        links++;
      else if (!inlineCode && ch === ")") links = Math.max(0, links - 1);
    }
    safe[i + 1] = !fenced && !inlineCode && brackets === 0 && links === 0 ? 1 : 0;
  }
  return safe;
}

function pickCut(chars: string[], start: number, end: number): number {
  const limit = end - start;
  const floor = Math.max(1, Math.floor(limit * 0.6));
  const safe = computeSafeCuts(chars, start, limit);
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
        if (safe[index] && match(index)) return start + index;
      }
    }
  }
  return end;
}

/**
 * 在段落、行或句子边界处拆分 Markdown 回复，每段不超过上限，
 * 并避免在行内代码、代码块或链接中间切断。拼接各段即为原文。
 */
export function chunkMarkdown(text: string, limit = QQ_TEXT_LIMIT): string[] {
  return splitChunks(text, limit, pickCut);
}
