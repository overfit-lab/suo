import { chunkText, QQ_TEXT_LIMIT, splitChunks } from "./qq-chunk.ts";
import type { QqFormat } from "./qq-types.ts";

type QqMessagePlan = {
  format: QqFormat;
  chunks: string[];
};

/** 按格式决定分段方式：Markdown 消息在行内语法安全的边界处切分，文字消息按普通边界切分。 */
export function planQqMessage(
  text: string,
  options: { format: QqFormat; limit?: number },
): QqMessagePlan {
  const limit = options.limit ?? QQ_TEXT_LIMIT;
  return options.format === "markdown"
    ? { format: "markdown", chunks: chunkMarkdown(text, limit) }
    : { format: "text", chunks: chunkText(text, limit) };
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
 * 在段落、行或句子边界处拆分 Markdown 回复，每段不超过上限，
 * 并避免在行内代码或链接中间切断。拼接各段即为原文。
 */
export function chunkMarkdown(text: string, limit = QQ_TEXT_LIMIT): string[] {
  return splitChunks(text, limit, pickCut);
}
