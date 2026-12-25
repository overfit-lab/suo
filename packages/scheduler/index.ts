import { mainConversationId } from "../contracts/conversation.ts";
import type { SchedulerHost } from "./types.ts";
import { queueDue } from "./entries.ts";
import { expireApproval } from "../policy/expire.ts";
import { approvalIsLive } from "../contracts/approvals.ts";
import { deliver } from "../events/index.ts";
import { learningTick } from "../learning/index.ts";
import { quiet } from "../autonomy/index.ts";
import { canQueueWake } from "../autonomy/budget.ts";

const INTENTION_DEFER_MS = 60_000;
const IMMEDIATE_POLL_DELAY_MS = 50;
const MIN_POLL_DELAY_MS = 500;
const MAX_POLL_DELAY_MS = 15_000;

interface DeferredIntention {
  fingerprint: string;
  until: number;
}

const deferredByStore = new WeakMap<
  SchedulerHost["s"],
  Map<string, DeferredIntention>
>();

function deferredMap(store: SchedulerHost["s"]) {
  let map = deferredByStore.get(store);
  if (!map) {
    map = new Map();
    deferredByStore.set(store, map);
  }
  return map;
}

function intentionEnvironmentFingerprint(work: SchedulerHost, now: number) {
  const prefsRow = work.s.get("preferences");
  const treeRow = work.s.get("bot_tree");
  return `${prefsRow?.revision ?? 0}:${treeRow?.revision ?? 0}:${quiet(work.s, now) ? 1 : 0}:${canQueueWake(work.s, now) ? 1 : 0}:${work.live.size}`;
}

export function nextPollDelay(work: SchedulerHost, now = Date.now()): number {
  const s = work.s;
  let next = now + MAX_POLL_DELAY_MS;
  const consider = (at: unknown) => {
    if (typeof at === "number" && Number.isFinite(at) && at < next) next = at;
  };
  if (s.byStatus("delivery", "queued").length > 0) return IMMEDIATE_POLL_DELAY_MS;
  if (s.byStatus("occurrence", "queued").length > 0) return IMMEDIATE_POLL_DELAY_MS;
  for (const approval of s.byStatus("approval", "pending"))
    consider(approval.expires);
  for (const schedule of s.byStatus("schedule", "active"))
    consider(schedule.at);
  const deferred = deferredMap(s);
  const envFp = intentionEnvironmentFingerprint(work, now);
  for (const intention of s.byStatus("intention", "active")) {
    const entry = deferred.get(intention.id);
    const deferUntil =
      entry && entry.fingerprint === envFp ? entry.until : 0;
    consider(Math.max(Number(intention.at ?? 0), deferUntil));
  }
  for (const intention of s.byStatus("intention", "due")) {
    const entry = deferred.get(intention.id);
    const deferUntil =
      entry && entry.fingerprint === envFp ? entry.until : now;
    consider(deferUntil);
  }
  return Math.max(MIN_POLL_DELAY_MS, Math.min(MAX_POLL_DELAY_MS, next - now));
}

export async function poll(this: SchedulerHost, now = Date.now()) {
  if (this.busy || this.closed) return;
  this.busy = true;
  try {
    for (const approval of this.s.byStatus("approval", "pending")) {
      if (!approvalIsLive(approval.expires, now)) {
        expireApproval(this.s, approval);
        this.waiting.get(approval.id)?.(false);
      }
    }
    await deliver(this);
    const deferred = deferredMap(this.s);
    const envFp = intentionEnvironmentFingerprint(this, now);
    for (const intention of [
      ...this.s.byStatus("intention", "active", undefined, now),
      ...this.s.byStatus("intention", "due"),
    ]) {
      const current = this.s.get(intention.id);
      if (!current || !["active", "due"].includes(current.status)) {
        deferred.delete(intention.id);
        continue;
      }
      const skip = deferred.get(intention.id);
      if (skip && skip.fingerprint === envFp && skip.until > now) continue;
      const input = {
        kind: "intention.due",
        source: "intention",
        id: intention.id,
        occurredAt: now,
        title: intention.title,
        cause: intention.cause,
      };
      const conversationId = String(
        intention.conversationId ?? mainConversationId,
      );
      await this.post(conversationId, input);
      const outcome = this.s
        .decisions(conversationId, "intention.due", "event")
        .filter((row) => row.eventId === intention.id)
        .at(-1);
      if (!outcome) continue;
      if (outcome.route === "none") {
        this.s.deleteDecision(outcome.id);
        deferred.set(intention.id, {
          fingerprint: envFp,
          until: now + INTENTION_DEFER_MS,
        });
        continue;
      }
      deferred.delete(intention.id);
      if (this.s.get(intention.id)?.status !== "cancelled")
        this.s.patch(intention.id, { status: "fired" });
    }
    for (const row of this.s.byStatus("schedule", "active", undefined, now))
      queueDue(this.s, row, now);
    for (const row of this.s.byStatus("occurrence", "queued")) {
      const entry = this.s.get(row.scheduleId);
      const repeat = row.repeat ?? entry?.repeat;
      const scheduleKind = entry?.scheduleKind ?? "reminder";
      const reminder = scheduleKind === "reminder";
      await this.post(String(row.conversationId ?? mainConversationId), {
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
        ...(reminder
          ? {
              notice: {
                title: row.title,
                schedule: row.scheduleId,
                body:
                  now - row.at > 60000 ? "Missed reminder" : "Reminder due",
              },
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
    await learningTick(this, now);
  } finally {
    this.busy = false;
  }
}
