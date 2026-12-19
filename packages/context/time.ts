import { DateTime, IANAZone } from "luxon";

export const defaultTimezone = "Asia/Shanghai";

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
  const local = time.setLocale("zh-CN");
  return `${local.toFormat("yyyy-MM-dd'T'HH:mm:ss.SSSZZ")} ${local.toFormat("cccc")} ${local.zoneName ?? zone}`;
}

export function formatDuration(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds} 秒`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    const rest = minutes % 60;
    return rest ? `${hours} 小时 ${rest} 分钟` : `${hours} 小时`;
  }
  const days = Math.floor(hours / 24);
  const rest = hours % 24;
  return rest ? `${days} 天 ${rest} 小时` : `${days} 天`;
}

export function formatAgo(then: number, now = Date.now()) {
  const elapsed = now - then;
  return elapsed < 60000 ? "刚刚" : `${formatDuration(elapsed)}前`;
}

export function formatRunningFor(start: number, now = Date.now()) {
  return `已运行 ${formatDuration(Math.max(0, now - start))}`;
}
