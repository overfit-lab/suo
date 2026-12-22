import type { Store } from "../storage/index.ts";

// Keep a small projection of host-issued receipts. Arguments, tool output,
// file contents, credentials and permission grants stay out of the transcript.
export function actionReceipt(name: string, result: unknown) {
  if (!result || typeof result !== "object") return {};
  const row = result as Record<string, unknown>;
  if (Array.isArray(result)) return { receipt: { count: result.length } };
  switch (name) {
    case "memory_search":
    case "tool_search":
      return { receipt: { count: row.total } };
    case "ls":
    case "find":
    case "grep":
      return {
        receipt: {
          count: Array.isArray(row.items) ? row.items.length : undefined,
          more: row.nextOffset != null,
        },
      };
    case "artifact_get":
    case "read":
    case "web_fetch":
    case "message_get": {
      const content = row.content ?? row.text;
      return {
        receipt: {
          characters: typeof content === "string" ? content.length : undefined,
          more: row.nextOffset != null,
        },
      };
    }
    case "bash":
    case "process":
      return { receipt: { process: row.status, exitCode: row.exitCode } };
    case "edit":
    case "write":
      return { receipt: { bytes: row.bytes } };
    case "artifact_create":
    case "task_create":
    case "schedule_create":
    case "intention_create":
    case "tree_evolve":
    case "memory_propose":
      return { receipt: { id: row.id, status: row.status } };
    default:
      return {};
  }
}

export function actionsFor(
  s: Store,
  chat: string,
  history: { runId?: string }[],
) {
  const runs = [
    ...new Set(history.flatMap((row) => (row.runId ? [row.runId] : []))),
  ].slice(-5);
  if (!runs.length) return;
  const rows = s.db
    .prepare(
      `SELECT payload FROM items
    WHERE kind='operation' AND chat=? AND json_extract(payload,'$.runId') IN (SELECT value FROM json_each(?))
    ORDER BY updated DESC,rowid DESC LIMIT 80`,
    )
    .all(chat, JSON.stringify(runs));
  if (!rows.length) return;
  const items = new Map<
    string,
    {
      turn: number;
      tool: string;
      outcome: string;
      count: number;
      subject?: string;
      error?: string;
      receipt?: unknown;
    }
  >();
  for (const row of rows) {
    const { runId, title, status, subject, error, receipt } = JSON.parse(
      String(row.payload),
    );
    const key = JSON.stringify([runId, title, status, subject, error, receipt]);
    const previous = items.get(key);
    if (previous) previous.count++;
    else if (items.size < 24)
      items.set(key, {
        turn: runs.length - runs.indexOf(runId),
        tool: title,
        outcome: status,
        count: 1,
        ...(subject ? { subject } : {}),
        ...(error ? { error } : {}),
        receipt,
      });
  }
  return [...items.values()].reverse();
}
