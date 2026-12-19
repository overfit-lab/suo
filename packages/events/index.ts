import { validateSkills } from "../behavior/skillNodes.ts";
import { z } from "zod";
import { reportSchema } from "../tasks/reports.ts";
import { repetition } from "../core/repetition.ts";
import { Store, digest, uid } from "../storage/index.ts";
import { blackboard, observe } from "../autonomy/index.ts";
import type { Life } from "../core/life.ts";
import {
  tick,
  read,
  ruleSchema,
  validateTree,
  type Node,
} from "../behavior/evaluator.ts";

const schema = z
  .object({
    kind: z.string().regex(/^[\w.:-]{1,100}$/),
    id: z
      .string()
      .min(1)
      .default(() => uid("event")),
    source: z.string().default("runtime"),
    occurredAt: z.number().default(() => Date.now()),
    correlationId: z.string().optional(),
    cause: z.string().optional(),
    notice: z
      .object({
        title: z.string(),
        body: z.string(),
        message: z.string().optional(),
        schedule: z.string(),
      })
      .optional(),
    messageId: z.string().optional(),
    taskReport: reportSchema.optional(),
    ambiguous: z.array(z.string()).optional(),
    workspaceId: z.string().optional(),
    action: z.object({ name: z.string(), status: z.string() }).optional(),
    title: z.string().optional(),
  })
  .passthrough();
export type EventInput = z.input<typeof schema>;
export type AgentEvent = z.output<typeof schema>;
export function eventFacts(work: Life, chat: string, input: EventInput) {
  const event = schema.parse(input);
  event.correlationId ??= event.id;
  const facts = {
    ...blackboard(work.s, chat, event.occurredAt, work.live.has(chat)),
    event,
    source: event.source,
    action: event.action,
  };
  return facts;
}
export function enqueue(s: Store, chat: string, input: EventInput) {
  const event = schema.parse(input);
  const id = "delivery_" + digest([chat, event.kind, event.id]);
  if (!s.get(id)) s.put("delivery", { chat, event, status: "queued" }, id);
}
export async function deliver(work: Life) {
  for (const row of work.s.byStatus("delivery", "queued")) {
    try {
      await work.post(row.chat, row.event);
      work.s.del(row.id);
    } catch {
      work.s.patch(row.id, { status: "needs_review" });
      work.s.inbox(row.chat, "事件处理需要核对", row.event.kind, {
        ref: row.id,
      });
    }
  }
}
// Ignore delivery-specific IDs. Escalations have their own stable identity
// even when a later message uses different wording.
export function repeatedEvent(
  work: Life,
  chat: string,
  event: AgentEvent,
  route: string,
) {
  const escalation = event.kind === "skill.escalated" && event.skillId;
  if (!escalation && route !== "none") {
    work.unhandled.delete(chat);
    return;
  }
  const { id, occurredAt, correlationId, cause, ...payload } = event;
  const key = digest(escalation ? [event.skillId, event.trigger] : payload);
  const next = work.unhandled.get(chat) ?? repetition<string>();
  work.unhandled.set(chat, next);
  const count = next(key);
  if (count) work.unhandled.delete(chat);
  return count;
}
export function record(
  work: Life,
  chat: string,
  facts: ReturnType<typeof eventFacts>,
  route: string,
  ruleIds: string[],
  phase = "event",
  status = "completed",
) {
  const { event } = facts;
  const key = "decision_" + digest([chat, phase, event.kind, event.id]);
  if (work.s.get(key)) return;
  const { text, ...meta } = event;
  work.s.tx(() => {
    work.s.put(
      "decision",
      {
        chat,
        phase,
        status,
        title: event.kind,
        eventId: event.id,
        correlationId: event.correlationId,
        route,
        repeated:
          phase === "event" && status === "completed"
            ? repeatedEvent(work, chat, event, route)
            : undefined,
        ruleIds,
        facts: { ...facts, event: meta },
      },
      key,
    );
    if (phase === "event") observe(work.s, chat, event.kind, event.id);
  });
  return key;
}
export function dedupeKey(
  paths: string[] | undefined,
  facts: ReturnType<typeof eventFacts>,
) {
  const fields = paths?.map((path) => read(facts, path));
  return fields?.length && fields.every((v) => v !== undefined)
    ? fields
    : facts.event.id;
}
export function replay(s: Store, chat: string, definition: unknown) {
  const spec = ruleSchema.parse(definition);
  validateTree(spec.root as Node, spec.phase);
  validateSkills(s,spec.root as Node);
  const rows = s.decisions(chat, spec.on, spec.phase);
  const seen = new Set<string>();
  const cooldowns: Record<string, number> = {};
  let total = 0,
    matched = 0,
    unknown = 0,
    agreed = 0;
  for (const row of rows) {
    const facts = structuredClone(row.facts);
    // JSON serializes the unlimited daily allowance (Infinity) as null.
    if (facts.remaining === null) facts.remaining = Infinity;
    const event = facts.event;
    if (event.messageId) {
      const msg = s.findMessage(event.messageId);
      if (!msg || msg.meta.suppressed) continue;
      event.text = msg.text;
    }
    if (
      (spec.scope.conversationId && spec.scope.conversationId !== chat) ||
      (spec.scope.workspaceId &&
        spec.scope.workspaceId !== (event.workspaceId ?? facts.chat.projectId))
    )
      continue;
    total++;
    const key = digest(dedupeKey(spec.dedupeBy, facts));
    if (seen.has(key) || facts.readOnly) continue;
    const result = tick(spec.root as Node, facts, cooldowns, facts.now);
    if (result.status === "unknown") unknown++;
    if (result.status !== "success") continue;
    matched++;
    seen.add(key);
    Object.assign(cooldowns, result.touched);
    if (
      (result.plan.some((n) => n.type === "agent") ? "agent" : "handled") ===
      row.route
    )
      agreed++;
  }
  return { total, matched, unknown, agreed };
}
