import type { Activity } from "../contracts/activity.ts";
import type { Message } from "../contracts/index.ts";
import type { Store } from "../storage/index.ts";

// Fetch only turns on this page, retaining their order even when a later step finishes first.
export function activityFor(
  s: Store,
  chat: string,
  messages: Message[],
  liveId?: string,
) {
  const turns = new Map<string, Activity>();
  const ids = messages.flatMap((m) =>
    m.role !== "user" && !m.meta.suppressed && m.meta.runId
      ? [m.meta.runId]
      : [],
  );
  if (liveId) ids.push(liveId);
  if (!ids.length) return turns;
  const page = JSON.stringify(ids);
  for (const row of s.db
    .prepare(
      `SELECT id,updated,json_extract(payload,'$.created') AS created,json_extract(payload,'$.status') AS status,json_extract(payload,'$.plan') AS plan FROM items WHERE kind='run' AND chat=? AND id IN (SELECT value FROM json_each(?))`,
    )
    .all(chat, page)) {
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
      `SELECT payload FROM items WHERE chat=? AND kind IN ('operation','usage','native_step') AND json_extract(payload,'$.runId') IN (SELECT value FROM json_each(?)) ORDER BY json_extract(payload,'$.created'),rowid`,
    )
    .all(chat, page)) {
    const {
      kind,
      runId,
      id,
      title,
      subject,
      created,
      updated,
      status,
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
        native,
        repeated,
        receipt,
      });
    }
  }
  return turns;
}
