import { learningStateId } from "./identity.ts";
import { blackboard } from "../autonomy/index.ts";
import { evaluation, decision } from "../behavior/program.ts";
import { rootOf } from "../behavior/root.ts";
import { isUserSource, type Item, type Message } from "../contracts/index.ts";
import { thresholdFields } from "../contracts/learning.ts";
import { isReadOnly } from "../contracts/permissions.ts";
import { learningCapabilities } from "../contracts/policies.ts";
import type { Store } from "../storage/index.ts";

export function sources(
  s: Store,
  conversationId: string,
  now = Date.now(),
  message?: Message,
) {
  const context = evaluation(
    s,
    rootOf(s),
    "context",
    "message",
    conversationId,
    {
      ...blackboard(s, conversationId, now, false),
      context: { kind: "conversation" },
      event: message ?? { kind: "message" },
    },
  );
  context.run.tick();
  return decision(context, "context").fields;
}

export function writable(s: Store, conversation: Item) {
  return (
    conversation.visibility !== "shared" &&
    !conversation.archived &&
    !isReadOnly(conversation.permission) &&
    learningCapabilities(s.prefs()["learning.mode"]).author
  );
}

export function watchLearningSettings(s: Store) {
  s.events.on("event", ({ type, ref }: { type: string; ref: string }) => {
    if (
      ref !== "bot_tree" &&
      ref !== "preferences" &&
      type !== "provider.updated"
    )
      return;
    for (const state of s.byStatus("learningState", "waiting"))
      s.patch(state.id, { status: "pending", at: 0, attempts: 0 });
  });
}

export function rememberTurn(s: Store, message: Message, run: Item) {
  if (
    run.status !== "completed" ||
    !run.response ||
    !isUserSource(message.source)
  )
    return;
  const conversation = s.need(message.conversationId, "conversation");
  const response = s.findMessage(String(run.response));
  if (
    !writable(s, conversation) ||
    response?.role !== "assistant" ||
    response.meta.suppressed ||
    message.meta.suppressed
  )
    return;
  if (
    [...message.text.trim()].length < 6 &&
    [...response.text.trim()].length < 24 &&
    !s.db
      .prepare(
        `SELECT 1 FROM items WHERE kind='operation' AND conversation=? AND json_extract(payload,'$.runId')=? LIMIT 1`,
      )
      .get(conversation.id, run.id)
  )
    return;
  const scope = "all";
  const id = learningStateId(conversation.id, conversation.projectId, scope);
  const old = s.get(id);
  const runs = [...(old?.runs ?? []), run.id].slice(
    -thresholdFields.turns.max,
  );
  s.put(
    "learningState",
    {
      conversationId: conversation.id,
      project: conversation.projectId,
      scope,
      runs,
      reviewPending: true,
      status: "pending",
      attempts: 0,
      at: 0,
    },
    id,
  );
}

export function rememberChange(
  s: Store,
  conversationId: string,
  memory: string,
) {
  const conversation = s.need(conversationId, "conversation");
  if (
    !writable(s, conversation) ||
    !sources(s, conversationId).includes("memory")
  )
    return;
  const scope = ["conversation"];
  const id = learningStateId(
    conversation.id,
    conversation.projectId,
    scope,
  );
  const changes = new Set<string>(s.get(id)?.changes);
  changes.add(memory);
  s.put(
    "learningState",
    {
      conversationId: conversation.id,
      project: conversation.projectId,
      scope,
      changes: [...changes].slice(-thresholdFields.memories.max),
      status: "pending",
      at: 0,
      attempts: 0,
    },
    id,
  );
}

export function visibleTurns(
  s: Store,
  state: Item,
  conversation: Item,
  ids: string[] = state.runs ?? [],
) {
  const turns = [];
  for (const id of ids) {
    const run = s.get(id);
    if (
      !run?.messageId ||
      !run.response ||
      run.conversationId !== conversation.id ||
      run.status !== "completed"
    )
      continue;
    const input = s.findMessage(String(run.messageId));
    const answer = s.findMessage(String(run.response));
    if (
      !input ||
      !answer ||
      !isUserSource(input.source) ||
      answer.meta.replyTo !== input.id ||
      [input, answer].some(
        (message) =>
          message.conversationId !== conversation.id ||
          message.status !== "done" ||
          message.meta.suppressed,
      )
    )
      continue;
    turns.push({ run, input, answer });
  }
  return turns;
}
export type Turns = ReturnType<typeof visibleTurns>;
