import { DateTime, IANAZone } from "luxon";
import { defaultTimezone } from "../contracts/settings.ts";

export { defaultTimezone };

export function resolveTimezone(timezone?: string) {
  return timezone && (timezone === "UTC" || IANAZone.isValidZone(timezone))
    ? timezone
    : defaultTimezone;
}

function inZone(ms: number, timezone?: string) {
  return DateTime.fromMillis(ms, { zone: resolveTimezone(timezone) });
}

export function formatTime(ms: number, timezone?: string) {
  return inZone(ms, timezone).toFormat("yyyy-MM-dd'T'HH:mm:ss.SSSZZ");
}

export function formatCurrentTime(
  instant: number | string,
  timezone?: string,
) {
  const zone = resolveTimezone(timezone);
  const time =
    typeof instant === "number"
      ? DateTime.fromMillis(instant, { zone })
      : DateTime.fromISO(instant, { zone, setZone: true }).setZone(zone);
  if (!time.isValid) return;
  const local = time.setLocale("en-US");
  return `${local.toFormat("yyyy-MM-dd'T'HH:mm:ss.SSSZZ")} ${local.toFormat("cccc")} ${local.zoneName ?? zone}`;
}

const units = (value: number, unit: string) =>
  `${value} ${unit}${value === 1 ? "" : "s"}`;

function formatDuration(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return units(seconds, "second");
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return units(minutes, "minute");
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    const rest = minutes % 60;
    return rest
      ? `${units(hours, "hour")} ${units(rest, "minute")}`
      : units(hours, "hour");
  }
  const days = Math.floor(hours / 24);
  const rest = hours % 24;
  return rest
    ? `${units(days, "day")} ${units(rest, "hour")}`
    : units(days, "day");
}

export function formatAgo(then: number, now = Date.now()) {
  const elapsed = now - then;
  return elapsed < 60000 ? "just now" : `${formatDuration(elapsed)} ago`;
}

export function formatRunningFor(start: number, now = Date.now()) {
  return `Running for ${formatDuration(Math.max(0, now - start))}`;
}
