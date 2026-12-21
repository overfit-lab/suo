export function err(error: unknown) {
  return (error instanceof Error ? error.message : String(error))
    .replace(/(bearer\s+|sk-)[\w.\-]+/gi, "[hidden]")
    .slice(0, 1000);
}
