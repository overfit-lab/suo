import { morning } from "./timeline.ts";
import { queueDue } from "./entries.ts";
import { blackboard } from "../autonomy/index.ts";
import type { Life } from "../core/life.ts";
import { DateTime } from "luxon";

import { expireApproval } from "../permissions/expire.ts";
import { deliver } from "../events/index.ts";
import { canQueueWake } from "../core/budget.ts";
import { quiet } from "../autonomy/index.ts";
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
        if (
          this.s.need(r.chat, "chat").archived ||
          !blackboard(this.s, r.chat, now, false).projectCanFollow
        )
          continue;
        if (!["active", "due"].includes(this.s.get(r.id)?.status)) continue;
        if (!canQueueWake(this.s, now)) break;
        await this.post(r.chat, {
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
      queueDue(this.s, row, now);
    for (const row of this.s.byStatus("occurrence", "queued")) {
      await this.post(row.chat, {
        id: row.id,
        kind: "schedule.due",
        occurredAt: now,
        source: "schedule",
        title: row.title,
        scheduleId: row.scheduleId,
        dueAt: row.at,
        note: row.note,
        notice: {
          title: row.title,
          schedule: row.scheduleId,
          body: now - row.at > 60000 ? "已错过的提醒" : "到时间了",
          message: [`提醒 · ${row.title}`, row.note].filter(Boolean).join("\n"),
        },
      });
      if (this.s.get(row.id)?.status === "queued")
        this.s.patch(row.id, { status: "delivered", deliveredAt: now });
    }
    this.watcher.sync(this, now);
    if (
      !quiet(this.s, now) &&
      DateTime.fromMillis(now, { zone: this.s.prefs().timezone }).hour >= 6
    )
      morning(this.s, now);
  } finally {
    this.busy = false;
  }
}
