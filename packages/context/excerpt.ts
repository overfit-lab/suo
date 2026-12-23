export function excerpt(text: string, size: number, marker = "…") {
  if (text.length <= size) return text;
  const half = Math.floor((size - marker.length) / 2);
  if (half <= 0) return marker.slice(0, size);
  return (
    text.slice(0, half).replace(/[\uD800-\uDBFF]$/, "") +
    marker +
    text.slice(-half).replace(/^[\uDC00-\uDFFF]/, "")
  );
}
