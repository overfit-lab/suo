import type { Life } from "../core/life.ts";
import { DateTime } from "luxon";
import { digest } from "../storage/index.ts";
import { expireApproval } from "../permissions/expire.ts";
import { deliver } from "../events/index.ts";
import { allowance } from "../core/budget.ts";
import { quiet } from "../autonomy/index.ts";
export function nextTime(
  millis: number,
  repeat: string,
  zone: string,
  now: number,
) {
  let date = DateTime.fromMillis(millis, { zone });
  if (repeat === "once") return null;
  do {
    date = date.plus({ days: repeat === "weekly" ? 7 : 1 });
  } while (
    date.toMillis() <= now ||
    (repeat === "weekdays" && date.weekday > 5)
  );
  return date.toMillis();
}
export async function poll(this: Life, now = Date.now()) {
  if (this.busy || this.closed) return;
  this.busy = true;
  try {
    for (const a of this.s.byStatus("approval", "pending"))
      if (
        a.status === "pending" &&
        a.expires <= now &&
        this.tree.decide("maintenance", "timeout", a.chat, {}).expire
      ) {
        expireApproval(this.s, a);
        this.waiting.get(a.id)?.(false);
      }
    await deliver(this);
    if (this.s.prefs().proactive !== "off" && !quiet(this.s, now)) {
      for (const r of [
        ...this.s.byStatus("intention", "active", undefined, now),
        ...this.s.byStatus("intention", "due"),
      ]) {
        if (this.s.need(r.chat, "chat").archived || this.active.has(r.chat))
          continue;
        if (!["active", "due"].includes(this.s.get(r.id)?.status)) continue;
        const queued = this.s
          .queue()
          .filter(
            (m) => m.source === "automation" || m.source === "delegate",
          ).length;
        if (allowance(this.s, "autonomous", now) <= queued) break;
        await this.fire(r.chat, {
          kind: "intention.due",
          source: "intention",
          id: r.id,
          occurredAt: now,
          title: r.title,
          cause: r.cause,
        });
        if (this.s.get(r.id)?.status !== "cancelled")
          this.s.patch(r.id, { status: "fired" });
      }
    }
    await this.meetings(now);
    for (const row of this.s.byStatus("schedule", "active", undefined, now))
      if (row.status === "active" && row.at <= now) {
        const next = nextTime(row.at, row.repeat, row.zone, now);
        this.s.tx(() => {
          this.s.put(
            "occurrence",
            {
              chat: row.chat,
              status: "queued",
              scheduleId: row.id,
              at: row.at,
              title: row.title,
            },
            "due_" + digest([row.id, row.at, row.revision]),
          );
          this.s.patch(row.id, {
            at: next || row.at,
            status: next ? "active" : "done",
            last: now,
          });
        });
      }
    for (const row of this.s.byStatus("occurrence", "queued")) {
      await this.fire(row.chat, {
        id: row.id,
        kind: "schedule.due",
        occurredAt: now,
        source: "schedule",
        title: row.title,
        scheduleId: row.scheduleId,
        notice: {
          title: row.title,
          schedule: row.scheduleId,
          body: now - row.at > 60000 ? "已错过的提醒" : "到时间了",
          message: `提醒 · ${row.title}`,
        },
      });
      this.s.del(row.id);
    }
  } finally {
    this.busy = false;
  }
}
