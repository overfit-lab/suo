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

export function mergeIds(
  older: string[],
  newer: string[],
  kind: "turns" | "memories",
) {
  return [...new Set([...older, ...newer].reverse())]
    .reverse()
    .slice(-thresholdFields[kind].max);
}

export function saveState(
  s: Store,
  conversation: { id: string; projectId?: string },
  changes: Record<string, unknown>,
) {
  const id = learningStateId(conversation.id, conversation.projectId);
  const state = {
    runs: [] as string[],
    reviewRuns: [] as string[],
    changes: [] as string[],
    ...s.get(id),
    ...changes,
    conversationId: conversation.id,
    project: conversation.projectId,
  };
  const pending =
    state.runs.length || state.reviewRuns.length || state.changes.length;
  return s.put(
    "learningState",
    { ...state, status: pending ? "pending" : "waiting" },
    id,
  );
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
  const old = s.get(learningStateId(conversation.id, conversation.projectId));
  if (old?.latestRun === run.id) return;
  return saveState(s, conversation, {
    latestRun: run.id,
    settledAt: Date.now(),
    runs: mergeIds(old?.runs ?? [], [run.id], "turns"),
    reviewRuns: mergeIds(old?.reviewRuns ?? [], [run.id], "turns"),
    quiet_review: undefined,
    dreaming: undefined,
  });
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
  const old = s.get(learningStateId(conversation.id, conversation.projectId));
  saveState(s, conversation, {
    changes: mergeIds(old?.changes ?? [], [memory], "memories"),
    dreaming: undefined,
  });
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
