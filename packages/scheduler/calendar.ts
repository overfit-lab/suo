import type { Life } from "../core/life.ts";
import { DateTime, IANAZone } from "luxon";
import { ensure } from "../storage/index.ts";
const minute = 60_000;
const maxMinutes = 1440;
const lead = 10 * minute;
export function schedule(
  this: Life,
  chat: string,
  title: string,
  when: string | number,
  repeat = "once",
  zone = this.s.prefs().timezone,
) {
  ensure(
    title.trim() && ["once", "daily", "weekly", "weekdays"].includes(repeat),
    "标题或重复周期无效",
  );
  ensure(IANAZone.isValidZone(zone) || zone === "UTC", "时区无效");
  const at =
    typeof when === "number"
      ? when
      : DateTime.fromISO(when, { zone }).toMillis();
  ensure(Number.isFinite(at) && at > Date.now() - 1000, "请选择未来的时间");
  return this.s.put("schedule", {
    chat,
    title,
    at,
    zone,
    repeat,
    status: "active",
  });
}
export function meeting(
  this: Life,
  chat: string,
  title: string,
  when: string | number,
  duration = 30,
  zone = this.s.prefs().timezone,
) {
  ensure(
    Number.isInteger(duration) && duration > 0 && duration <= maxMinutes,
    `会议时长应为 1 到 ${maxMinutes} 分钟`,
  );
  return this.s.tx(() => {
    const row = this.schedule(chat, title, when, "once", zone);
    return this.s.patch(row.id, {
      meeting: true,
      duration,
      soon: row.at - lead,
    });
  });
}
export async function meetings(this: Life, now: number) {
  const span = maxMinutes * minute;
  const meetings = this.s.meetings(now - span, now + lead + span);
  for (const row of meetings) {
    if (
      row.status !== "active" ||
      row.soon > now ||
      row.at <= now ||
      row.notified
    )
      continue;
    const conflict = meetings.some(
      (other) =>
        other.id !== row.id &&
        other.chat === row.chat &&
        other.at < row.at + row.duration * minute &&
        other.at + other.duration * minute > row.at,
    );
    const event = {
      id: row.id + "-" + row.at,
      kind: "calendar.meeting_soon",
      source: "calendar",
      occurredAt: now,
      meetingId: row.id,
      startsAt: row.at,
      title: row.title,
      conflict,
    };
    await this.post(row.chat, {
      ...event,
      notice: {
        title: row.title,
        schedule: row.id,
        body: conflict ? "即将开始，与其他会议时间重叠" : "会议即将开始",
      },
    });
    this.s.tx(() => {
      this.s.patch(row.id, { notified: now });
    });
  }
}
