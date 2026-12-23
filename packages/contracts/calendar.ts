import { DateTime } from "luxon";
import type { Item } from "./index.ts";

export const repeats = ["once", "daily", "weekly", "weekdays"] as const;
export type Repeat = (typeof repeats)[number];
export const scheduleKinds = ["reminder", "task"] as const;
export type ScheduleKind = (typeof scheduleKinds)[number];
export function calendarTime(value: string | number, zone: string) {
  if (typeof value === "number")
    return DateTime.fromMillis(value, { zone }).toMillis();
  const date = DateTime.fromISO(value, { zone });
  return /T.*(?:Z|[+-]\d{2}(?::?\d{2})?)$/i.test(value)
    ? date.toMillis()
    : firstOffset(date);
}
function firstOffset(date: DateTime) {
  return Math.min(...date.getPossibleOffsets().map((d) => d.toMillis()));
}
// Always advance from the original wall clock. A spring gap affects just that date.
export function* occurrences(
  row: Record<string, any>,
  low: number,
  high: number,
) {
  const until = Number.isFinite(row.until) ? row.until : Infinity;
  const end = Math.min(high, until);
  if (
    row.status === "deleted" ||
    !Number.isFinite(row.start) ||
    row.start >= end
  )
    return;
  const start = DateTime.fromMillis(row.start, { zone: row.zone });
  if (row.repeat === "once") {
    if (row.start >= low) yield row.start;
    return;
  }
  const step = row.repeat === "weekly" ? 7 : 1;
  let n = Math.max(0, Math.floor((low - row.start) / (86400000 * step)) - 1);
  for (; ; n++) {
    const date = start.plus({ days: n * step });
    const at = n ? firstOffset(date) : row.start;
    if (!Number.isFinite(at) || at >= end) return;
    if (at >= low && (row.repeat !== "weekdays" || date.weekday <= 5)) yield at;
  }
}
export function latestOccurrence(row: Record<string, any>, now: number) {
  const until = Number.isFinite(row.until) ? row.until : Infinity;
  if (row.repeat === "once")
    return row.start <= now && row.start < until ? row.start : undefined;
  const bound = Math.min(now + 1, until);
  // The longest interval is a calendar week, including an offset transition.
  const low = Math.max(row.start, bound - 8 * 86400000);
  return [...occurrences(row, low, bound)].at(-1);
}
export function nextOccurrence(row: Record<string, any>, after: number) {
  return occurrences(row, Math.max(after + 1, row.start), Infinity).next()
    .value;
}
export function entriesBetween(
  rows: Item[],
  low: number,
  high: number,
  history: Item[] = [],
) {
  const results = new Map(history.map((r) => [`${r.scheduleId}/${r.at}`, r]));
  return rows
    .flatMap((row) =>
      [...occurrences(row, low, high)].map(
        (at) =>
          ({
            ...row,
            at,
            until: undefined,
            outcome: results.get(`${row.id}/${at}`)?.outcome,
          }) as Item,
      ),
    )
    .sort((a, b) => a.at - b.at);
}
