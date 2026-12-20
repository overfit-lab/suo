import { IANAZone } from "luxon";
import {
  calendarTime,
  latestOccurrence,
  nextOccurrence,
  repeats,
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
  const zone = args.zone ?? old?.zone ?? s.prefs().timezone;
  ensure(title && repeats.includes(repeat), "请填写标题并选择重复周期");
  ensure(IANAZone.isValidZone(zone) || zone === "UTC", "时区无效");
  const start = calendarTime(args.at ?? old?.start, zone);
  const moved =
    old?.start !== start || old.zone !== zone || old.repeat !== repeat;
  ensure(Number.isFinite(start), "请填写有效的开始时间");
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
    "结束时间应晚于开始时间",
  );
  const note = args.note ?? old?.note ?? "";
  ensure(typeof note === "string" && note.length <= 8192, "备注最多 8192 字");
  const row = {
    chat,
    title,
    repeat,
    zone,
    start,
    until,
    note,
    by: old?.by ?? by,
  };
  if (old?.meeting)
    ensure(
      repeat === "once" && until && until - start <= 86400000,
      "会议时长应在一天内",
    );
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
      ...(old?.meeting
        ? {
            duration: (until! - start) / 60000,
            soon: start - 600000,
            notified: moved ? undefined : old.notified,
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
    "助手只能修改自己在本聊天创建的日程",
    403,
  );
  ensure(row.status !== "deleted", "请先恢复日程", 409);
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
  ensure(row.status === "deleted", "请选择已删除的日程");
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
    "请选择本日程的有效日期",
  );
  ensure(outcome?.trim() && outcome.length <= 8192, "请填写结果，最多 8192 字");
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
