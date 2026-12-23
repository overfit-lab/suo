function escapeHtml(text: string) {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export function oauthPage(title: string, body: string, ok: boolean) {
  const color = ok ? "#0f766e" : "#b91c1c";
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title><style>body{font-family:system-ui,sans-serif;max-width:460px;margin:14vh auto;padding:24px;color:#111;line-height:1.6}h1{font-size:18px;margin:0 0 8px;color:${color}}p{margin:0;color:#444;font-size:14px}</style></head><body><h1>${escapeHtml(title)}</h1><p>${escapeHtml(body)}</p></body></html>`;
}
