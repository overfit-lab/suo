import { executionChat } from "../context/projectScope.ts";
import { isReadOnly } from "../contracts/permissions.ts";
import { DateTime } from "luxon";
import { z } from "zod";
import { ensure, Store } from "../storage/index.ts";
import { allowance, canQueueWake } from "../core/budget.ts";

export const quietPattern = /^([01]\d|2[0-3]):[0-5]\d-([01]\d|2[0-3]):[0-5]\d$/;
export function quiet(s: Store, now: number) {
  const prefs = s.prefs();
  if (!quietPattern.test(prefs.quiet)) return false;
  const [start, end] = prefs.quiet.split("-");
  const t = DateTime.fromMillis(now, { zone: prefs.timezone }).toFormat(
    "HH:mm",
  );
  if (start === end) return false;
  return start < end ? t >= start && t < end : t >= start || t < end;
}
export function blackboard(s: Store, chat: string, now: number, busy: boolean) {
  const c = executionChat(s, chat);
  const prefs = s.prefs();
  return {
    chat: {
      id: chat,
      projectId: c.projectId,
      shared: !!c.shared,
      readOnly: isReadOnly(c.permission),
      permission: c.permission,
      archived: !!c.archived,
    },
    hour: DateTime.fromMillis(now, { zone: prefs.timezone }).hour,
    learningMode: prefs["learning.mode"],
    projectCanFollow: s.get(c.projectId)?.proactive === "do",
    canWake: canQueueWake(s, now),
    now,
    busy,
    quiet: quiet(s, now),
    timezone: prefs.timezone,
    pendingWork: !!(s.queue().length || s.byStatus("task", "queued").length),
    pendingTasks: s.byStatus("task", "waiting_input", chat).length,
    activeIntentions: s.byStatus("intention", "active", chat).length,
    remaining: allowance(s, "autonomous", now),
    proactive: prefs.proactive || "on",
    lastActivity: c.activity,
  };
}
export const intentionInput = {
  title: z.string().trim().min(1).max(1000),
  at: z.number().int().positive().optional().describe("Future ms"),
  on: z
    .string()
    .regex(/^[\w.:-]{1,100}$/)
    .optional()
    .describe("Event name"),
};
export function intend(s: Store, chat: string, input: unknown) {
  const args = z.object(intentionInput).parse(input);
  ensure(!!args.at !== !!args.on, "请选择跟进时间或触发事件");
  ensure(!args.at || args.at > Date.now(), "请选择未来的时间");
  ensure(
    args.on !== "intention.due" && args.on !== "agent.requested",
    "请选择其他触发事件",
  );
  return s.put("intention", { chat, ...args, status: "active" });
}
export function observe(s: Store, chat: string, kind: string, eventId: string) {
  for (const r of s.byStatus("intention", "active", chat))
    if (r.on === kind) s.patch(r.id, { status: "due", cause: eventId });
}

export function cancelIntention(
  s: Store,
  chat: string,
  id: string,
  revision?: number,
) {
  const row = s.need(id, "intention");
  ensure(
    row.chat === chat && ["active", "due"].includes(row.status),
    "请选择当前聊天中待跟进的事项",
  );
  return s.patch(id, { status: "cancelled" }, revision);
}
