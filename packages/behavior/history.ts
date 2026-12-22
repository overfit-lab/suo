import { uid, type Store } from "../storage/index.ts";
import type { evaluation } from "./program.ts";

export function recordCheck(
  store: Store,
  conversationId: string,
  { run, entries, revision }: ReturnType<typeof evaluation>,
) {
  const { event, action } = run.facts;
  const { phase, on } = run.facts;
  const ruleIds = [...entries].flatMap(([id, entry]) =>
    entry.rule && run.frames.get(id)?.claimed ? [id] : [],
  );
  const messageId = phase === "context" ? event?.id : undefined;
  const eventId = messageId ?? uid("check");
  const facts = {
    ...run.facts,
    event: {
      kind: on,
      id: eventId,
      messageId,
      source: event?.source,
      role: event?.role,
    },
    action: action && {
      name: action.name,
      effect: action.effect,
      source: action.source,
      status: action.status,
    },
  };
  store.put("decision", {
    conversationId,
    phase,
    title: on,
    status: "completed",
    eventId,
    ruleIds,
    treeRevision: revision,
    trace: run.trace(),
    facts,
  });
}
