import type { Store } from "../storage/index.ts";

export function actionReceipt(name: string, result: unknown) {
  if (!result || typeof result !== "object") return {};
  if (Array.isArray(result)) return { receipt: { count: result.length } };
  const row = result as Record<string, unknown>;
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
    case "create_task":
    case "open_conversation":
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
  conversationId: string,
  history: { runId?: string }[],
) {
  const runs = [
    ...new Set(history.flatMap((row) => (row.runId ? [row.runId] : []))),
  ].slice(-5);
  if (!runs.length) return;
  const rows = s.db
    .prepare(
      `SELECT payload FROM items
       WHERE kind='operation' AND conversation=? AND json_extract(payload,'$.runId') IN (SELECT value FROM json_each(?))
       ORDER BY updated DESC,rowid DESC LIMIT 80`,
    )
    .all(conversationId, JSON.stringify(runs));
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
  for (const raw of rows) {
    const row = raw && typeof raw === "object" && "payload" in raw ? raw : undefined;
    if (!row || typeof row.payload !== "string") continue;
    const parsed = JSON.parse(row.payload) as Record<string, unknown>;
    const { runId, title, status, subject, error, receipt } = parsed;
    const key = JSON.stringify([runId, title, status, subject, error, receipt]);
    const previous = items.get(key);
    if (previous) previous.count++;
    else if (items.size < 24)
      items.set(key, {
        turn: runs.length - runs.indexOf(String(runId)),
        tool: String(title),
        outcome: String(status),
        count: 1,
        ...(typeof subject === "string" ? { subject } : {}),
        ...(typeof error === "string" ? { error } : {}),
        receipt,
      });
  }
  return [...items.values()].reverse();
}
