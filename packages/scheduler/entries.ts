import { IANAZone } from "luxon";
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
  chat: string,
  args: Record<string, any>,
  by: Actor,
  old?: Item,
) {
  if (old) authorize(old, chat, by);
  const title = (args.title ?? old?.title)?.trim();
  const repeat = args.repeat ?? old?.repeat ?? "once";
  const scheduleKind = args.scheduleKind ?? old?.scheduleKind ?? "reminder";
  const zone = args.zone ?? old?.zone ?? s.prefs().timezone;
  ensure(title && repeats.includes(repeat), "Enter a title and choose a repeat interval");
  ensure(
    scheduleKinds.includes(scheduleKind),
    "Choose reminder or task for scheduleKind",
  );
  ensure(IANAZone.isValidZone(zone) || zone === "UTC", "Invalid time zone");
  const start = calendarTime(args.at ?? old?.start, zone);
  const moved =
    old?.start !== start || old.zone !== zone || old.repeat !== repeat;
  ensure(Number.isFinite(start), "Enter a valid start time");
  const until =
    args.until === undefined
      ? old?.until
        ? start + old.until - old.start
        : undefined
      : args.until === "" || args.until === null
        ? undefined
        : calendarTime(args.until, zone);
  ensure(
    until === undefined || (Number.isFinite(until) && until > start),
    "End time must be later than start time",
  );
  const note = args.note ?? old?.note ?? "";
  ensure(typeof note === "string" && note.length <= 8192, "Note must be at most 8192 characters");
  const row = {
    chat,
    title,
    repeat,
    scheduleKind,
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
function authorize(row: Item, chat: string, by: Actor) {
  ensure(
    by === "owner" || (row.by === "agent" && row.chat === chat),
    "Assistants can only modify schedules they created in this chat",
    403,
  );
  ensure(row.status !== "deleted", "Restore the schedule first", 409);
}
export function removeEntry(s: Store, row: Item, chat: string, by: Actor) {
  authorize(row, chat, by);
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
    for (const x of s.byStatus("occurrence", "queued"))
      if (x.scheduleId === row.id) s.patch(x.id, { status: "cancelled" });
    trimDeleted(s);
    return removed;
  });
}
export function trimDeleted(s: Store) {
  for (const old of s
    .byStatus("schedule", "deleted")
    .sort((a, b) => b.removedOrder - a.removedOrder)
    .slice(50)) {
    for (const x of s.all("occurrence", old.chat))
      if (x.scheduleId === old.id) s.del(x.id);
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
  chat: string,
  by: Actor,
  at: number,
  outcome: string,
) {
  authorize(row, chat, by);
  ensure(
    Number.isFinite(at) && occurrences(row, at, at + 1).next().value === at,
    "Choose a valid occurrence for this schedule",
  );
  ensure(outcome?.trim() && outcome.length <= 8192, "Enter an outcome of up to 8192 characters");
  const id = occurrenceId(row, at);
  return s.put(
    "occurrence",
    {
      scheduleId: row.id,
      chat: row.chat,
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
  s.tx(() => {
    if (row.doneThrough === undefined || at > row.doneThrough)
      s.put(
        "occurrence",
        {
          chat: row.chat,
          status: "queued",
          scheduleId: row.id,
          at,
          title: row.title,
          note: row.note,
          repeat: row.repeat,
        },
        occurrenceId(row, at),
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
