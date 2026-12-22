import type { Life } from "../core/life.ts";
import { queueDue } from "./entries.ts";
import { expireApproval } from "../policy/expire.ts";
import { deliver, eventFacts } from "../events/index.ts";
import { clockTick } from "../behavior/clock.ts";
import { learningCycle } from "../learning/index.ts";

export async function poll(this: Life, now = Date.now()) {
  if (this.busy || this.closed) return;
  this.busy = true;
  try {
    for (const approval of this.s.byStatus("approval", "pending")) {
      if (approval.expires <= now) {
        expireApproval(this.s, approval);
        this.waiting.get(approval.id)?.(false);
      }
    }
    await deliver(this);
    for (const intention of [
      ...this.s.byStatus("intention", "active", undefined, now),
      ...this.s.byStatus("intention", "due"),
    ]) {
      if (
        !["active", "due"].includes(this.s.get(intention.id)?.status)
      )
        continue;
      const input = {
        kind: "intention.due",
        source: "intention",
        id: intention.id,
        occurredAt: now,
        title: intention.title,
        cause: intention.cause,
      };
      const conversationId = String(intention.conversationId ?? "main");
      const probe = this.tree.decide(
        "event",
        "intention.due",
        conversationId,
        eventFacts(this, conversationId, input),
      );
      if (probe.route === "none") continue;
      await this.post(conversationId, input);
      if (this.s.get(intention.id)?.status !== "cancelled")
        this.s.patch(intention.id, { status: "fired" });
    }
    for (const row of this.s.byStatus("schedule", "active", undefined, now))
      queueDue(this.s, row, now);
    for (const row of this.s.byStatus("occurrence", "queued")) {
      const entry = this.s.get(row.scheduleId);
      const repeat = row.repeat ?? entry?.repeat;
      const scheduleKind = entry?.scheduleKind ?? "reminder";
      await this.post(String(row.conversationId ?? "main"), {
        id: row.id,
        kind: "schedule.due",
        occurredAt: now,
        source: "schedule",
        title: row.title,
        scheduleId: row.scheduleId,
        scheduleKind,
        by: entry?.by ?? "owner",
        dueAt: row.at,
        note: row.note,
        repeat,
        notice: {
          title: row.title,
          schedule: row.scheduleId,
          body: now - row.at > 60000 ? "Missed reminder" : "Reminder due",
        },
        ...(scheduleKind === "reminder"
          ? {
              chatMessage: [`Reminder · ${row.title}`, row.note]
                .filter(Boolean)
                .join("\n"),
            }
          : {}),
      });
      if (this.s.get(row.id)?.status === "queued")
        this.s.patch(row.id, { status: "delivered", deliveredAt: now });
    }
    this.watcher.sync(this, now);
    this.feeds.pollDue(now);
    this.email.pollDue(now);
    await clockTick(this, now, learningCycle(this, now));
  } finally {
    this.busy = false;
  }
}
