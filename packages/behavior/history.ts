import { uid, type Store } from "../storage/index.ts";
import type { evaluation } from "./program.ts";

// Synchronous checks have no event delivery. Save references for replay, keeping
// request arguments, approval payloads and message bodies out of the journal.
export function recordCheck(
  store: Store,
  chat: string,
  { run, entries, revision }: ReturnType<typeof evaluation>,
) {
  const { event, action, results, limits, ...board } = run.facts;
  const { phase, on } = board;
  const ruleIds = [...entries].flatMap(([id, entry]) =>
    entry.rule && run.frames.get(id)?.claimed ? [id] : [],
  );
  const messageId = phase === "context" ? event?.id : undefined;
  const eventId = messageId ?? uid("check");
  const facts = {
    ...board,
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
    chat,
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
