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
  const rows = s
    .db.prepare(
      `SELECT id, updated, json_extract(payload,'$.attemptId') AS attemptId,
              json_extract(payload,'$.title') AS title,
              json_extract(payload,'$.status') AS status
       FROM items
       WHERE kind='run' AND conversation=? AND json_extract(payload,'$.taskId')=?
       ORDER BY rowid DESC`,
    )
    .all(task.conversationId, id);
  const ids = rows.map((row) => String((row as { id?: unknown }).id));
  const activities = readActivity(s, task.conversationId, ids);
  return rows.map((raw) => {
    const row = raw as Record<string, unknown>;
    const attemptId = row.attemptId ? String(row.attemptId) : undefined;
    const attempt = attemptId ? s.get(attemptId) : undefined;
    return {
      id: String(row.id),
      attempt: Number(attempt?.attempt ?? 0),
      activity: activities.get(String(row.id)),
    };
  });
}

export function activityFor(
  s: Store,
  conversationId: string,
  messages: Message[],
  liveId?: string,
) {
  const ids = messages.flatMap((message) => activityId(message) ?? []);
  if (liveId) ids.push(liveId);
  return readActivity(s, conversationId, ids);
}

function activityReceipt(
  value: unknown,
): {
  id?: string;
  status?: string;
  bytes?: number;
  process?: string;
  exitCode?: number;
  count?: number;
  characters?: number;
  more?: boolean;
} | undefined {
  if (!value || typeof value !== "object") return;
  const row = value as Record<string, unknown>;
  return {
    ...(typeof row.id === "string" ? { id: row.id } : {}),
    ...(typeof row.status === "string" ? { status: row.status } : {}),
    ...(typeof row.bytes === "number" ? { bytes: row.bytes } : {}),
    ...(typeof row.process === "string" ? { process: row.process } : {}),
    ...(typeof row.exitCode === "number" ? { exitCode: row.exitCode } : {}),
    ...(typeof row.count === "number" ? { count: row.count } : {}),
    ...(typeof row.characters === "number"
      ? { characters: row.characters }
      : {}),
    ...(typeof row.more === "boolean" ? { more: row.more } : {}),
  };
}

function readActivity(s: Store, conversationId: string, ids: string[]) {
  const turns = new Map<string, Activity>();
  const sources = new Set([conversationId]);
  if (!ids.length) return turns;
  const page = JSON.stringify(ids);
  for (const raw of s.db
    .prepare(
      `SELECT id,updated,json_extract(payload,'$.activityConversationId') AS source,json_extract(payload,'$.created') AS created,json_extract(payload,'$.status') AS status,json_extract(payload,'$.plan') AS plan FROM items WHERE kind='run' AND conversation=? AND id IN (SELECT value FROM json_each(?))`,
    )
    .all(conversationId, page)) {
    const row = raw as Record<string, unknown>;
    if (row.source) sources.add(String(row.source));
    turns.set(String(row.id), {
      created: Number(row.created),
      updated: Number(row.updated),
      status: String(row.status),
      plan: row.plan ? JSON.parse(String(row.plan)) : undefined,
      steps: [],
    });
  }
  for (const raw of s.db
    .prepare(
      `SELECT payload FROM items WHERE conversation IN (SELECT value FROM json_each(?)) AND kind IN ('operation','usage','native_step') AND json_extract(payload,'$.runId') IN (SELECT value FROM json_each(?)) ORDER BY json_extract(payload,'$.created'),rowid`,
    )
    .all(JSON.stringify([...sources]), page)) {
    const parsed = (raw as { payload?: unknown }).payload;
    if (typeof parsed !== "string") continue;
    const {
      kind,
      runId,
      id,
      title,
      subject,
      command,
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
      summaryRequests,
      requests,
    } = JSON.parse(parsed) as Record<string, unknown>;
    const turn = turns.get(String(runId));
    if (!turn) continue;
    if (kind === "usage")
      turn.usage = {
        reported: Boolean(reported),
        input: Number(input ?? 0),
        output: Number(output ?? 0),
        cacheRead: Number(cacheRead ?? 0),
        cacheWrite: Number(cacheWrite ?? 0),
        cost: Number(cost ?? 0),
        compactions: Number(compactions ?? 0),
        summaryRequests: Number(summaryRequests ?? 0),
        requests: Number(requests ?? 0),
      };
    else {
      const native = kind === "native_step";
      const interrupted =
        native &&
        turn.status !== "running" &&
        ["running", "pending"].includes(String(status));
      turn.steps.push({
        id: String(id),
        title: String(title ?? ""),
        subject: typeof subject === "string" ? subject : undefined,
        ...(typeof command === "string" ? { command } : {}),
        created: Number(created ?? 0),
        updated: Number(updated ?? 0),
        status: interrupted
          ? turn.status === "cancelled"
            ? "cancelled"
            : "unreported"
          : String(status),
        ...(typeof error === "string" ? { error } : {}),
        native,
        repeated: repeated ? Number(repeated) : undefined,
        receipt: activityReceipt(receipt),
      });
    }
  }
  const receiptIds = new Set<string>();
  for (const turn of turns.values()) {
    for (const step of turn.steps) {
      if (step.receipt?.id) receiptIds.add(step.receipt.id);
    }
  }
  if (receiptIds.size) {
    const resolved = new Map<string, { title?: string; status?: string }>();
    for (const raw of s.db
      .prepare(
        `SELECT id, json_extract(payload,'$.title') AS title, json_extract(payload,'$.status') AS status
         FROM items WHERE id IN (SELECT value FROM json_each(?))`,
      )
      .all(JSON.stringify([...receiptIds]))) {
      const row = raw as Record<string, unknown>;
      resolved.set(String(row.id), {
        title: typeof row.title === "string" ? row.title : undefined,
        status: typeof row.status === "string" ? row.status : undefined,
      });
    }
    for (const turn of turns.values()) {
      for (const step of turn.steps) {
        const id = step.receipt?.id;
        if (!id) continue;
        const target = resolved.get(id);
        if (!target) continue;
        if (target.title && !step.receipt!.title) step.receipt!.title = target.title;
        if (target.status && !step.receipt!.status) step.receipt!.status = target.status;
      }
    }
  }
  return turns;
}
