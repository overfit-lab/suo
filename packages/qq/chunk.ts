export const QQ_TEXT_LIMIT = 1500;

/** 在边界处截断一段文本，返回截断位置（绝对下标）。 */
type ChunkPicker = (chars: string[], start: number, end: number) => number;

function boundaryCut(chars: string[], start: number, end: number) {
  const floor = start + Math.floor((end - start) * 0.6);
  for (let i = end; i > floor; i--) {
    if ("\n，。！？；：、 \t".includes(chars[i - 1])) return i;
  }
  return end;
}

/** 按长度上限拆分文本，由 pick 决定每段的截断位置。 */
export function splitChunks(
  text: string,
  limit: number,
  pick: ChunkPicker = boundaryCut,
): string[] {
  if (!text) return [];
  if (!Number.isInteger(limit) || limit < 1)
    throw new Error("limit must be a positive integer");
  const chars = Array.from(text);
  if (chars.length <= limit) return [text];
  const chunks: string[] = [];
  let start = 0;
  while (start < chars.length) {
    const end = Math.min(start + limit, chars.length);
    const cut = end === chars.length ? end : pick(chars, start, end);
    const chunk = chars.slice(start, cut).join("");
    if (chunk) chunks.push(chunk);
    start = cut;
  }
  return chunks;
}

/** Split a long reply into QQ text-message chunks without breaking code points. */
export function chunkText(text: string, limit = QQ_TEXT_LIMIT): string[] {
  return splitChunks(text, limit);
}
