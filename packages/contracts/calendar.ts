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
  if (
    row.status === "deleted" ||
    !Number.isFinite(row.start) ||
    row.start >= high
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
    if (!Number.isFinite(at) || at >= high) return;
    if (at >= low && (row.repeat !== "weekdays" || date.weekday <= 5)) yield at;
  }
}
export function latestOccurrence(row: Record<string, any>, now: number) {
  if (row.repeat === "once") return row.start <= now ? row.start : undefined;
  // The longest interval is a calendar week, including an offset transition.
  return [...occurrences(row, now - 8 * 86400000, now + 1)].at(-1);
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
    .flatMap((row) => {
      const span = row.until ? row.until - row.start : 0;
      return [...occurrences(row, low - span, high)]
        .filter((at) => at >= low || at + span > low)
        .map(
          (at) =>
            ({
              ...row,
              at,
              until: span ? at + span : undefined,
              outcome: results.get(`${row.id}/${at}`)?.outcome,
            }) as Item,
        );
    })
    .sort((a, b) => a.at - b.at);
}
