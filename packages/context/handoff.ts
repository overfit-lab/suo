import { excerpt as shorten } from "./excerpt.ts";
import type { Store } from "../storage/index.ts";
import type { TurnContext, HistoryRow } from "./assembly.ts";
import { journalLimits } from "./timeline.ts";
import { formatTime } from "./time.ts";

export function externalOrigin(source?: string) {
  switch (source) {
    case "automation":
      return "Automation event";
    case "delegate":
      return "Chat handoff";
    case "worker":
      return "Background task";
    case "qq":
      return "send via QQ";
    case "weixin":
      return "send via WeChat";
    default:
      return "";
  }
}

export function messageOrigin(source?: string) {
  return externalOrigin(source) || "User";
}

export function historyText(row: HistoryRow, timezone?: string) {
  const label =
    row.role === "system"
      ? "Notice, reference only"
      : row.role === "assistant"
        ? ""
        : messageOrigin(row.source);
  const header =
    label &&
    [label, formatTime(row.created, timezone)].filter(Boolean).join(" · ");
  const notes = [
    row.files?.length && `Attachments ${row.files.join(", ")}`,
    row.reference && `Quote ${JSON.stringify(row.reference)}`,
  ].filter(Boolean);
  return [header && `【${header}】`, row.text, ...notes]
    .filter(Boolean)
    .join("\n");
}

const limits = {
  total: 36_000,
  state: 2_000,
  tools: 8_000,
  input: 1_000,
  output: 2_000,
  message: 8_000,
  minimum: 256,
};
const shortened = "\n[middle omitted]\n";
const omission = "[Some earlier messages or tool details omitted]";

const excerpt = (text: string, limit: number) =>
  shorten(text, limit, shortened);

type Entry = { seq: number; order: number; text: string };

function evidence(store: Store, chat: string, history: HistoryRow[]) {
  const positions = new Map(
    history.flatMap((row) =>
      row.runId ? [[row.runId, row.seq] as const] : [],
    ),
  );
  const entries: Entry[] = [];
  if (!positions.size) return { entries, omitted: false };
  const records = store.db
    .prepare(
      `SELECT json_extract(payload,'$.runId') AS run,
    json_extract(payload,'$.title') AS tool, json_extract(payload,'$.subject') AS subject,
    json_extract(payload,'$.status') AS status, json_extract(payload,'$.receipt') AS receipt
    FROM items WHERE conversation=? AND kind IN ('operation','native_step')
    AND json_extract(payload,'$.runId') IN (SELECT value FROM json_each(?))
    ORDER BY updated DESC,rowid DESC LIMIT ?`,
    )
    .iterate(chat, JSON.stringify([...positions.keys()]), journalLimits.rows);
  let remaining = limits.tools;
  for (const row of records) {
    if (remaining < limits.minimum) return { entries, omitted: true };
    if (row.tool === "think" || row.tool === "plan") continue;
    const input = excerpt(
      `[tool] ${row.tool} ${row.subject ?? ""}`.trim(),
      Math.min(limits.input, Math.floor(remaining / 2)),
    );
    const output = excerpt(
      `[result] ${row.status} ${row.receipt ?? ""}`.trim(),
      Math.min(limits.output, remaining - input.length - 3),
    );
    const text = `${input}\n${output}`;
    entries.push({
      seq: positions.get(String(row.run))!,
      order: -entries.length - 1,
      text,
    });
    remaining -= text.length + 2;
  }
  return { entries, omitted: false };
}

export function buildHandoff(
  store: Store,
  context: TurnContext,
  truncated: boolean,
) {
  const history = (context.history ?? []).map((row, seq) => ({ ...row, seq }));
  if (!history.length) return "";
  const priority = new Set([
    history.find((row) => row.role === "user"),
    history.findLast((row) => row.role === "user"),
    history.findLast((row) => row.role === "assistant"),
  ]);
  const rank = (row: HistoryRow) => (priority.has(row) ? 0 : 1);
  const state = excerpt(
    (context.tasks ?? [])
      .map(
        (task) => `[task ${task.status}] ${task.title} ${task.progress ?? ""}`,
      )
      .join("\n"),
    limits.state,
  );
  const header = "【Earlier conversation, reference only】";
  const footer = "【End of earlier conversation】";
  const tools = evidence(store, context.conversationId!, history);
  const entries = tools.entries;
  let remaining =
    limits.total -
    header.length -
    footer.length -
    state.length -
    omission.length -
    8;
  for (const entry of entries) remaining -= entry.text.length + 2;
  let omitted = truncated || tools.omitted;
  for (const row of [...history].sort(
    (left, right) => rank(left) - rank(right) || right.seq - left.seq,
  )) {
    if (remaining < limits.minimum) {
      omitted = true;
      break;
    }
    const label = row.role;
    const original = `[${label}] ${historyText(row, context.timezone)}`;
    const text = excerpt(original, Math.min(remaining, limits.message) - 2);
    omitted ||= text !== original;
    entries.push({ seq: row.seq, order: 0, text });
    remaining -= text.length + 2;
  }
  entries.sort(
    (left, right) => left.seq - right.seq || left.order - right.order,
  );
  return [
    header,
    state,
    omitted && omission,
    ...entries.map((entry) => entry.text),
    footer,
  ]
    .filter(Boolean)
    .join("\n\n");
}
