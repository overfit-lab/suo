export const resultLimit = 16_384;

// Limits apply to serialized JSON. Keep enough space for the offset, field
// names and metadata, even for quoted text, control characters and emoji.
export function textPage(
  source: string,
  offset: number,
  length: number,
  metadata: object = {},
) {
  const remaining = resultLimit - JSON.stringify(metadata).length - 64;
  let text = source.slice(offset, offset + length);
  while (text.length > 1 && JSON.stringify(text).length > remaining)
    text = text.slice(0, Math.ceil(text.length / 2));
  if (text.length > 1 && /[\uD800-\uDBFF]$/.test(text))
    text = text.slice(0, -1);
  const end = offset + text.length;
  return { text, nextOffset: end < source.length ? end : null };
}
