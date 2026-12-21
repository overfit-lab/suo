import { learningStateId } from "./identity.ts";
import { blackboard } from "../autonomy/index.ts";
import { evaluation, decision } from "../behavior/program.ts";
import { rootOf } from "../behavior/root.ts";
import { isUserSource, type Item, type Message } from "../contracts/index.ts";
import { thresholdFields } from "../contracts/learning.ts";
import { isReadOnly } from "../contracts/permissions.ts";
import { learningCapabilities } from "../contracts/policies.ts";
import { digest, type Store } from "../storage/index.ts";

export function sources(
  s: Store,
  chat: string,
  now = Date.now(),
  message?: Message,
) {
  const context = evaluation(s, rootOf(s), "context", "message", chat, {
    ...blackboard(s, chat, now, false),
    context: { kind: "chat" },
    event: message ?? { kind: "message" },
  });
  context.run.tick();
  return decision(context, "context").fields;
}
export function writable(s: Store, chat: Item) {
  return (
    !chat.shared &&
    !chat.archived &&
    !isReadOnly(chat.permission) &&
    learningCapabilities(s.prefs()["learning.mode"]).author
  );
}

export function watchLearningSettings(s: Store) {
  s.events.on("event", ({ type, ref }) => {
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
  const chat = s.need(message.chat, "chat");
  const response = s.findMessage(run.response);
  if (
    !writable(s, chat) ||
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
        `SELECT 1 FROM items WHERE kind='operation' AND chat=? AND json_extract(payload,'$.runId')=? LIMIT 1`,
      )
      .get(chat.id, run.id)
  )
    return;
  const scope = "all";
  const id = learningStateId(chat.id, chat.projectId, scope);
  const old = s.get(id);
  const runs = [...(old?.runs ?? []), run.id].slice(-thresholdFields.turns.max);
  s.put(
    "learningState",
    {
      chat: chat.id,
      project: chat.projectId,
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

export function rememberChange(s: Store, chatId: string, memory: string) {
  const chat = s.need(chatId, "chat");
  if (!writable(s, chat) || !sources(s, chatId).includes("memory")) return;
  const scope = ["conversation"];
  const id = learningStateId(chat.id, chat.projectId, scope);
  const changes = new Set<string>(s.get(id)?.changes);
  changes.add(memory);
  s.put(
    "learningState",
    {
      chat: chat.id,
      project: chat.projectId,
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
  chat: Item,
  ids: string[] = state.runs ?? [],
) {
  const turns = [];
  for (const id of ids) {
    const run = s.get(id);
    if (
      !run?.messageId ||
      !run.response ||
      run.chat !== chat.id ||
      run.status !== "completed"
    )
      continue;
    const input = s.findMessage(run.messageId);
    const answer = s.findMessage(run.response);
    if (
      !input ||
      !answer ||
      !isUserSource(input.source) ||
      answer.meta.replyTo !== input.id ||
      [input, answer].some(
        (m) => m.chat !== chat.id || m.status !== "done" || m.meta.suppressed,
      )
    )
      continue;
    turns.push({ run, input, answer });
  }
  return turns;
}
export type Turns = ReturnType<typeof visibleTurns>;
