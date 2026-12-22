import type { Activity } from "../contracts/activity.ts";
import type { Message } from "../contracts/index.ts";
import type { Store } from "../storage/index.ts";

export function activityId(message: Message) {
  if (message.meta.suppressed) return;
  if (message.role === "user") {
    if (message.source !== "delegate" || message.status === "done") return;
  }
  return message.meta.runId as string | undefined;
}
export function taskActivity(s: Store, id: string) {
  const task = s.need(id, "task");
  if (!task.targetChat) return [];
  const rows = s.db
    .prepare(
      `SELECT id,json_extract(payload,'$.parentRun') AS attempt FROM items WHERE kind='run' AND chat=? AND json_extract(payload,'$.taskId')=? ORDER BY rowid DESC`,
    )
    .all(task.targetChat, id);
  const activities = readActivity(
    s,
    task.targetChat,
    rows.map((row) => String(row.id)),
  );
  return rows.map((row) => ({
    id: row.id,
    attempt: row.attempt,
    activity: activities.get(String(row.id)),
  }));
}

// Fetch only turns on this page, retaining their order even when a later step finishes first.
export function activityFor(
  s: Store,
  chat: string,
  messages: Message[],
  liveId?: string,
) {
  const ids = messages.flatMap((message) => activityId(message) ?? []);
  if (liveId) ids.push(liveId);
  return readActivity(s, chat, ids);
}
function readActivity(s: Store, chat: string, ids: string[]) {
  const turns = new Map<string, Activity>();
  const sources = new Set([chat]);
  if (!ids.length) return turns;
  const page = JSON.stringify(ids);
  for (const row of s.db
    .prepare(
      `SELECT id,updated,json_extract(payload,'$.activityChat') AS source,json_extract(payload,'$.created') AS created,json_extract(payload,'$.status') AS status,json_extract(payload,'$.plan') AS plan FROM items WHERE kind='run' AND chat=? AND id IN (SELECT value FROM json_each(?))`,
    )
    .all(chat, page)) {
    if (row.source) sources.add(String(row.source));
    turns.set(String(row.id), {
      created: Number(row.created),
      updated: Number(row.updated),
      status: String(row.status),
      plan: row.plan ? JSON.parse(String(row.plan)) : undefined,
      steps: [],
    });
  }
  for (const row of s.db
    .prepare(
      `SELECT payload FROM items WHERE chat IN (SELECT value FROM json_each(?)) AND kind IN ('operation','usage','native_step') AND json_extract(payload,'$.runId') IN (SELECT value FROM json_each(?)) ORDER BY json_extract(payload,'$.created'),rowid`,
    )
    .all(JSON.stringify([...sources]), page)) {
    const {
      kind,
      runId,
      id,
      title,
      subject,
      created,
      updated,
      status,
      error,
      repeated,
      receipt,
      reported,
      input,
      output,
      cacheRead,
      cacheWrite,
      cost,
      compactions,
      recoveries,
      summaryRequests,
      requests,
    } = JSON.parse(String(row.payload));
    const turn = turns.get(runId);
    if (!turn) continue;
    if (kind === "usage")
      turn.usage = {
        reported,
        input,
        output,
        cacheRead,
        cacheWrite,
        cost,
        compactions,
        recoveries,
        summaryRequests,
        requests,
      };
    else {
      const native = kind === "native_step";
      const interrupted =
        native &&
        turn.status !== "running" &&
        ["running", "pending"].includes(status);
      turn.steps.push({
        id,
        title,
        subject,
        created,
        updated,
        status: interrupted
          ? turn.status === "cancelled"
            ? "cancelled"
            : "unreported"
          : status,
        ...(error ? { error } : {}),
        native,
        repeated,
        receipt,
      });
    }
  }
  return turns;
}
