import { DateTime } from "luxon";
import { z } from "zod";
import { ensure, type Store } from "../storage/index.ts";
import { allowance } from "../core/budget.ts";
import { defaultPermission } from "../contracts/permissions.ts";
import { quietPattern } from "../contracts/settings.ts";

export { quietPattern };

export function quiet(s: Store, now: number) {
  const prefs = s.prefs();
  if (!quietPattern.test(prefs.quiet)) return false;
  const [start, end] = prefs.quiet.split("-");
  const time = DateTime.fromMillis(now, { zone: prefs.timezone }).toFormat(
    "HH:mm",
  );
  if (start === end) return false;
  return start < end ? time >= start && time < end : time >= start || time < end;
}

export function blackboard(
  s: Store,
  conversationId: string,
  now: number,
  busy: boolean,
) {
  const conversation = s.need(conversationId, "conversation");
  const prefs = s.prefs();
  const local = DateTime.fromMillis(now, { zone: prefs.timezone });
  const queuedMessages = s.queue();
  const remaining = allowance(s, "autonomous", now);
  const queuedWakes = queuedMessages.filter(
    (message) =>
      message.source === "automation" || message.source === "delegate",
  ).length;
  return {
    conversation: {
      id: conversationId,
      branched: !!conversation.parentId,
      projectId: conversation.projectId,
      workspaceMode: conversation.workspaceMode,
      visibility: conversation.visibility,
      permission: conversation.permission ?? defaultPermission,
      archived: !!conversation.archived,
      activity: conversation.activity,
    },
    hour: local.hour,
    minute: local.minute,
    weekday: local.weekday,
    learningMode: prefs["learning.mode"],
    projectCanFollow: conversation.projectId
      ? s.get(conversation.projectId)?.proactive === "do"
      : false,
    canWake: remaining > queuedWakes,
    now,
    busy,
    quiet: quiet(s, now),
    timezone: prefs.timezone,
    pendingWork: !!(
      queuedMessages.length || s.byStatus("task", "queued").length
    ),
    pendingTasks: s.byStatus("task", "waiting_input", conversationId).length,
    activeIntentions: s.byStatus("intention", "active", conversationId).length,
    remaining,
    proactive: prefs.proactive || "on",
    lastActivity: conversation.activity,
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

export function intend(s: Store, conversationId: string, input: unknown) {
  const args = z.object(intentionInput).parse(input);
  ensure(!!args.at !== !!args.on, "Choose a follow-up time or trigger event");
  ensure(!args.at || args.at > Date.now(), "Choose a future time");
  ensure(
    args.on !== "intention.due" && args.on !== "agent.requested",
    "Choose another trigger event",
  );
  return s.put("intention", {
    conversationId,
    ...args,
    status: "active",
  });
}

export function observe(
  s: Store,
  conversationId: string,
  kind: string,
  eventId: string,
) {
  for (const row of s.byStatus("intention", "active", conversationId))
    if (row.on === kind) s.patch(row.id, { status: "due", cause: eventId });
}

export function cancelIntention(
  s: Store,
  conversationId: string,
  id: string,
  revision?: number,
) {
  const row = s.need(id, "intention");
  ensure(
    row.conversationId === conversationId &&
      ["active", "due"].includes(row.status),
    "Select an active follow-up in this conversation",
  );
  return s.patch(id, { status: "cancelled" }, revision);
}
