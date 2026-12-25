import { flash } from "../api/api";

export function download(blob: Blob, name: string) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

export async function exportTree(svg: SVGSVGElement, format: "svg" | "png") {
  const bounds = (svg.firstElementChild as SVGGElement).getBBox();
  const width = Math.ceil(bounds.width) + 48,
    height = Math.ceil(bounds.height) + 48;
  const clone = svg.cloneNode(true) as SVGSVGElement;
  const sources = svg.querySelectorAll("*");
  clone.querySelectorAll<SVGElement>("*").forEach((element, index) => {
    const style = getComputedStyle(sources[index]);
    for (const prop of [
      "fill",
      "stroke",
      "stroke-width",
      "stroke-linecap",
      "stroke-linejoin",
      "stroke-dasharray",
      "opacity",
      "font-size",
      "font-weight",
      "paint-order",
      "color",
    ])
      element.style.setProperty(prop, style.getPropertyValue(prop));
    if (element.localName === "text")
      element.style.fontFamily = "system-ui, sans-serif";
    element.removeAttribute("tabindex");
  });
  clone.firstElementChild!.removeAttribute("transform");
  clone.setAttribute(
    "viewBox",
    `${bounds.x - 24} ${bounds.y - 24} ${width} ${height}`,
  );
  clone.setAttribute("width", String(width));
  clone.setAttribute("height", String(height));
  clone.style.background = getComputedStyle(svg.parentElement!).backgroundColor;
  const blob = new Blob([new XMLSerializer().serializeToString(clone)], {
    type: "image/svg+xml",
  });
  if (format === "svg") return download(blob, "行为树.svg");
  const image = new Image();
  image.src = URL.createObjectURL(blob);
  try {
    await image.decode();
    const canvas = document.createElement("canvas");
    const scale = Math.min(
      2,
      4096 / Math.max(width, height),
      Math.sqrt(8000000 / (width * height)),
    );
    canvas.width = Math.max(1, Math.floor(width * scale));
    canvas.height = Math.max(1, Math.floor(height * scale));
    canvas
      .getContext("2d")!
      .drawImage(image, 0, 0, canvas.width, canvas.height);
    canvas.toBlob((png) =>
      png ? download(png, "行为树.png") : flash("导出图片失败"),
    );
  } catch {
    flash("导出图片失败");
  } finally {
    URL.revokeObjectURL(image.src);
  }
}
