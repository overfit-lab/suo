export const QQ_TEXT_LIMIT = 1500;

/** Split a long reply into QQ text-message chunks without breaking code points. */
export function chunkText(text: string, limit = QQ_TEXT_LIMIT): string[] {
  if (!text) return [];
  if (!Number.isInteger(limit) || limit < 1)
    throw new Error("limit must be a positive integer");
  const chars = Array.from(text);
  if (chars.length <= limit) return [text];
  const chunks: string[] = [];
  let start = 0;
  while (start < chars.length) {
    let end = Math.min(start + limit, chars.length);
    if (end < chars.length) {
      const floor = start + Math.floor(limit * 0.6);
      for (let i = end; i > floor; i--) {
        if ("\n，。！？；：、 \t".includes(chars[i - 1])) {
          end = i;
          break;
        }
      }
    }
    const chunk = chars.slice(start, end).join("");
    if (chunk) chunks.push(chunk);
    start = end;
  }
  return chunks;
}
