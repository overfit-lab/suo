import { z } from "zod";
import { reportSchema } from "../contracts/tasks.ts";
import { readFact } from "../contracts/facts.ts";
import { repetition } from "../shared/repetition.ts";
import { Store, digest, uid } from "../storage/index.ts";
import { blackboard, observe } from "../autonomy/index.ts";

export interface EventHost {
  s: Store;
  live: Map<string, any>;
  unhandled: Map<string, (key: string) => number | undefined>;
  post(
    conversationId: string,
    input: EventInput,
    phase?: string,
    owner?: AbortController,
  ): Promise<unknown>;
}

export const noticeLinkSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("url"),
    url: z.string().url(),
    label: z.string().min(1).max(40).optional(),
  }),
  z.object({
    kind: z.literal("page"),
    page: z.string().min(1).max(40),
    section: z.string().max(60).optional(),
    item: z.string().max(120).optional(),
    label: z.string().min(1).max(40).optional(),
  }),
  z.object({
    kind: z.literal("conversation"),
    conversationId: z.string().min(1).max(120),
    label: z.string().min(1).max(40).optional(),
  }),
]);
export type NoticeLink = z.infer<typeof noticeLinkSchema>;

const schema = z
  .object({
    kind: z.string().regex(/^[\w.:-]{1,100}$/),
    id: z.string().min(1).default(() => uid("event")),
    source: z.string().default("runtime"),
    occurredAt: z.number().default(() => Date.now()),
    correlationId: z.string().optional(),
    cause: z.string().optional(),
    notice: z
      .object({
        title: z.string(),
        body: z.string(),
        sourceLabel: z.string().max(80).optional(),
        links: z.array(noticeLinkSchema).max(4).optional(),
        schedule: z.string().optional(),
        task: z.string().optional(),
        approval: z.string().optional(),
        ref: z.string().optional(),
      })
      .optional(),
    chatMessage: z.string().min(1).optional(),
    messageId: z.string().optional(),
    taskReport: reportSchema.optional(),
    taskId: z.string().optional(),
    files: z.array(z.string()).optional(),
    projectId: z.string().optional(),
    action: z.object({ name: z.string(), status: z.string() }).optional(),
    title: z.string().optional(),
  })
  .passthrough();
export type EventInput = z.input<typeof schema>;
export type AgentEvent = z.output<typeof schema>;

export function eventFacts(work: EventHost, conversationId: string, input: EventInput) {
  const event = schema.parse(input);
  event.correlationId ??= event.id;
  const facts = {
    ...blackboard(work.s, conversationId, event.occurredAt, work.live.has(conversationId)),
    event,
    source: event.source,
    action: event.action,
  };
  return facts;
}

export function enqueue(s: Store, conversationId: string, input: EventInput) {
  const event = schema.parse(input);
  const id = "delivery_" + digest([conversationId, event.kind, event.id]);
  if (!s.get(id)) {
    s.put("delivery", { conversationId, event, status: "queued" }, id);
    s.events.emit("schedule.wakeup");
  }
}

export async function deliver(work: EventHost) {
  for (const row of work.s.byStatus("delivery", "queued")) {
    try {
      await work.post(row.conversationId, row.event);
      work.s.del(row.id);
    } catch {
      work.s.patch(row.id, { status: "needs_review" });
    }
  }
}

export function repeatedEvent(
  work: EventHost,
  conversationId: string,
  event: AgentEvent,
  route: string,
) {
  const escalation = event.kind === "skill.escalated" && event.skillId;
  if (!escalation && route !== "none") {
    work.unhandled.delete(conversationId);
    return;
  }
  const { id, occurredAt, correlationId, cause, ...payload } = event;
  const key = digest(escalation ? [event.skillId, event.trigger] : payload);
  const next = work.unhandled.get(conversationId) ?? repetition<string>();
  work.unhandled.set(conversationId, next);
  const count = next(key);
  if (count) work.unhandled.delete(conversationId);
  return count;
}

export function record(
  work: EventHost,
  conversationId: string,
  facts: ReturnType<typeof eventFacts>,
  route: string,
  ruleIds: string[],
  phase = "event",
  status = "completed",
) {
  const { event } = facts;
  const key = "decision_" + digest([conversationId, phase, event.kind, event.id]);
  if (work.s.decision(key)) return;
  const { text, ...meta } = event;
  work.s.tx(() => {
    work.s.putDecision(
      {
        conversationId,
        phase,
        status,
        title: event.kind,
        eventId: event.id,
        correlationId: event.correlationId,
        route,
        repeated:
          phase === "event" && status === "completed"
            ? repeatedEvent(work, conversationId, event, route)
            : undefined,
        ruleIds,
        facts: { ...facts, event: meta },
      },
      key,
    );
    if (phase === "event") observe(work.s, conversationId, event.kind, event.id);
  });
  return key;
}

export function dedupeKey(
  paths: string[] | undefined,
  facts: ReturnType<typeof eventFacts>,
) {
  const fields = paths?.map((path) => readFact(facts, path));
  return fields?.length && fields.every((value) => value !== undefined)
    ? fields
    : facts.event.id;
}

export function finishAction(
  s: Store,
  operation: { id: string; conversationId: string; publish?: boolean; title?: string; runId?: string },
  status: string,
  fields: Record<string, unknown> = {},
) {
  return s.tx(() => {
    const result = s.patch(operation.id, { ...fields, status });
    if (operation.publish)
      enqueue(s, operation.conversationId, {
        kind: `action.${status}`,
        id: operation.id,
        source: "tool",
        action: { name: String(operation.title ?? ""), status },
        correlationId: operation.runId,
      });
    return result;
  });
}
