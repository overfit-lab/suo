export type PanelField = {
  key: string;
  value: unknown;
  markdown: boolean;
};

const taskMarkdownFields = new Set(["progress", "question", "error", "result"]);

export function panelFields(
  panel: string,
  row: Record<string, any>,
): PanelField[] {
  const entries: [string, unknown][] = [
    ["body", row.body],
    [
      "checkpoint",
      typeof row.checkpoint === "string"
        ? row.checkpoint
        : row.checkpoint?.next && `下一步 · ${row.checkpoint.next}`,
    ],
    ["directory", row.directory],
    ["progress", row.progress],
    ["question", row.question],
    ["error", row.error],
    ["result", row.result],
  ];
  return entries
    .filter(([, value]) => Boolean(value))
    .map(([key, value]) => ({
      key,
      value,
      markdown: panel === "任务" && taskMarkdownFields.has(key),
    }));
}
