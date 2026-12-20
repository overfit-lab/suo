import type { Life } from "../core/life.ts";
import { saveEntry } from "./entries.ts";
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
  return saveEntry(this.s, chat, { title, at: when, repeat, zone }, "owner");
}
export function meeting(
  this: Life,
  chat: string,
  title: string,
  when: string | number,
  duration = 30,
  zone = this.s.prefs().timezone,
  note = "",
  until?: string | number,
) {
  ensure(
    Number.isInteger(duration) && duration > 0 && duration <= maxMinutes,
    `会议时长应为 1 到 ${maxMinutes} 分钟`,
  );
  return this.s.tx(() => {
    const row = saveEntry(
      this.s,
      chat,
      { title, at: when, zone, note, until },
      "owner",
    );
    if (row.until) duration = (row.until - row.start) / minute;
    ensure(duration >= 1 && duration <= maxMinutes, "会议时长应在一天内");
    return this.s.patch(row.id, {
      meeting: true,
      until: row.start + duration * minute,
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
