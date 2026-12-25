import { IANAZone } from "luxon";
import { taskTarget } from "../contracts/tasks.ts";
import {
  calendarTime,
  latestOccurrence,
  nextOccurrence,
  repeats,
  scheduleKinds,
  occurrences,
} from "../contracts/calendar.ts";
import type { Item } from "../contracts/index.ts";
import { ensure, digest, type Store } from "../storage/index.ts";

type Actor = "owner" | "agent";

export function saveEntry(
  s: Store,
  conversationId: string,
  args: Record<string, unknown>,
  by: Actor,
  old?: Item,
) {
  if (old) authorize(old, conversationId, by);
  const title = String(args.title ?? old?.title ?? "").trim();
  const repeat = String(args.repeat ?? old?.repeat ?? "once");
  const scheduleKind = String(
    args.scheduleKind ?? old?.scheduleKind ?? "reminder",
  );
  const target =
    scheduleKind === "task"
      ? taskTarget.parse(args.target ?? old?.target)
      : undefined;
  if (target === "new")
    ensure(
      s.need(conversationId, "conversation").visibility === "private",
      "请在私人对话中创建任务分叉",
      403,
    );
  const zone = String(args.zone ?? old?.zone ?? s.prefs().timezone);
  ensure(
    title && repeats.includes(repeat as never),
    "Enter a title and choose a repeat interval",
  );
  ensure(
    scheduleKinds.includes(scheduleKind as never),
    "Choose reminder or task for scheduleKind",
  );
  ensure(IANAZone.isValidZone(zone) || zone === "UTC", "Invalid time zone");
  const rawStart = args.at ?? old?.start;
  ensure(
    typeof rawStart === "string" || typeof rawStart === "number",
    "Enter a valid start time",
  );
  const start = calendarTime(rawStart, zone);
  ensure(Number.isFinite(start), "Enter a valid start time");
  const until =
    args.until === undefined
      ? old?.until
        ? start + old.until - old.start
        : undefined
      : args.until === "" || args.until === null
        ? undefined
        : typeof args.until === "string" || typeof args.until === "number"
          ? calendarTime(args.until, zone)
          : (() => {
              throw new Error("Enter a valid end time");
            })();
  ensure(
    until === undefined || (Number.isFinite(until) && until > start),
    "End time must be later than start time",
  );
  const note = args.note ?? old?.note ?? "";
  ensure(
    typeof note === "string" && note.length <= 8192,
    "Note must be at most 8192 characters",
  );
  const moved =
    old?.start !== start ||
    old.zone !== zone ||
    old.repeat !== repeat ||
    old.until !== until;
  const row = {
    conversationId,
    title,
    repeat,
    scheduleKind,
    target,
    zone,
    start,
    until,
    note,
    by: old?.by ?? by,
  };
  const now = Date.now();
  const missed = start < now - 1000 ? latestOccurrence(row, now) : undefined;
  const next = nextOccurrence(row, missed ?? start - 1);
  return s.put(
    "schedule",
    {
      ...row,
      ...(moved
        ? {
            at: next ?? start,
            status: next ? "active" : "done",
            doneThrough: missed,
            missed: missed ? now : undefined,
            last: undefined,
          }
        : {}),
    },
    old?.id,
    old?.revision,
  );
}

function authorize(row: Item, conversationId: string, by: Actor) {
  ensure(
    by === "owner" ||
      (row.by === "agent" && row.conversationId === conversationId),
    "Assistants can only modify schedules they created in this conversation",
    403,
  );
  ensure(row.status !== "deleted", "Restore the schedule first", 409);
}

export function removeEntry(
  s: Store,
  row: Item,
  conversationId: string,
  by: Actor,
) {
  authorize(row, conversationId, by);
  return s.tx(() => {
    const removed = s.patch(
      row.id,
      {
        status: "deleted",
        previousStatus: row.status,
        removedOrder: s.cursor() + 1,
      },
      row.revision,
    );
    for (const occurrence of s.byStatus("occurrence", "queued"))
      if (occurrence.scheduleId === row.id)
        s.patch(occurrence.id, { status: "cancelled" });
    trimDeleted(s);
    return removed;
  });
}

export function trimDeleted(s: Store) {
  for (const old of s
    .byStatus("schedule", "deleted")
    .sort((left, right) => right.removedOrder - left.removedOrder)
    .slice(50)) {
    for (const occurrence of s.all("occurrence", old.conversationId))
      if (occurrence.scheduleId === old.id) s.del(occurrence.id);
    s.del(old.id);
  }
}

export function restoreEntry(s: Store, row: Item) {
  ensure(row.status === "deleted", "Select a deleted schedule");
  return s.patch(
    row.id,
    {
      status: row.previousStatus,
      previousStatus: undefined,
      removedOrder: undefined,
    },
    row.revision,
  );
}

export function occurrenceId(row: Item, at: number) {
  return "due_" + digest([row.id, at]);
}

export function recordOutcome(
  s: Store,
  row: Item,
  conversationId: string,
  by: Actor,
  at: number,
  outcome: string,
) {
  authorize(row, conversationId, by);
  ensure(
    Number.isFinite(at) && occurrences(row, at, at + 1).next().value === at,
    "Choose a valid occurrence for this schedule",
  );
  ensure(
    outcome?.trim() && outcome.length <= 8192,
    "Enter an outcome of up to 8192 characters",
  );
  const id = occurrenceId(row, at);
  return s.put(
    "occurrence",
    {
      scheduleId: row.id,
      conversationId: row.conversationId,
      title: row.title,
      at,
      outcome: outcome.trim(),
      completedAt: Date.now(),
      status: s.get(id)?.status ?? "recorded",
    },
    id,
  );
}

export function queueDue(s: Store, row: Item, now: number) {
  const at = latestOccurrence(row, now);
  if (at === undefined) return;
  const next = nextOccurrence(row, now);
  const id = occurrenceId(row, at);
  s.tx(() => {
    const existing = s.get(id);
    if (
      (row.doneThrough === undefined || at > row.doneThrough) &&
      existing?.status !== "recorded" &&
      existing?.status !== "delivered"
    )
      s.put(
        "occurrence",
        {
          conversationId: row.conversationId,
          status: "queued",
          scheduleId: row.id,
          at,
          title: row.title,
          note: row.note,
          repeat: row.repeat,
        },
        id,
      );
    s.patch(
      row.id,
      {
        at: next ?? at,
        status: next ? "active" : "done",
        doneThrough: Math.max(row.doneThrough ?? at, at),
        last: now,
      },
      row.revision,
    );
  });
}
