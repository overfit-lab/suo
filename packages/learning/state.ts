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

export function writable(
  s: Store,
  conversation: Item,
  allowArchivedPreLoss = false,
) {
  return (
    conversation.visibility !== "shared" &&
    (allowArchivedPreLoss || !conversation.archived) &&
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
    skillRuns: [] as string[],
    changes: [] as string[],
    skillTasks: [] as string[],
    skillIssues: [] as Array<{ skillId: string; reason: string; at: number }>,
    globalTasks: [] as string[],
    frictions: [] as Array<{ kind: string; ref: string; at: number }>,
    preLoss: false,
    ...s.get(id),
    ...changes,
    conversationId: conversation.id,
    project: conversation.projectId,
  };
  const pending =
    state.runs.length ||
    state.reviewRuns.length ||
    state.skillRuns.length ||
    state.changes.length ||
    state.skillTasks.length ||
    state.skillIssues.length ||
    state.globalTasks.length ||
    state.frictions.length ||
    state.preLoss;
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
    skillRuns: mergeIds(old?.skillRuns ?? [], [run.id], "turns"),
    memory_consolidation: undefined,
    skill_extraction: undefined,
    tree_evolution: undefined,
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
    changedAt: Date.now(),
    memory_consolidation: undefined,
  });
}

export function visibleRunIds(s: Store, conversation: Item, ids: string[]) {
  if (!ids.length) return [];
  const rows = s.db
    .prepare(
      `SELECT run.id, request.source FROM json_each(?) AS batch
     JOIN items AS run ON run.id=batch.value
     JOIN messages AS request ON request.id=json_extract(run.payload,'$.messageId')
     JOIN messages AS answer ON answer.id=json_extract(run.payload,'$.response')
     WHERE run.kind='run' AND run.conversation=? AND json_extract(run.payload,'$.status')='completed'
       AND request.conversation=run.conversation AND answer.conversation=run.conversation
       AND request.role='user' AND answer.role='assistant'
       AND request.status='done' AND answer.status='done'
       AND json_extract(answer.meta,'$.replyTo')=request.id
       AND NOT coalesce(json_extract(request.meta,'$.suppressed'),0)
       AND NOT coalesce(json_extract(answer.meta,'$.suppressed'),0)
     ORDER BY batch.key`,
    )
    .all(JSON.stringify(ids), conversation.id);
  return rows
    .filter(({ source }) => isUserSource(String(source)))
    .map(({ id }) => String(id));
}

export function visibleTurns(s: Store, conversation: Item, ids: string[]) {
  return visibleRunIds(s, conversation, ids).map((id) => {
    const run = s.need(id, "run");
    return { run, input: s.msg(run.messageId), answer: s.msg(run.response) };
  });
}
export type Turns = ReturnType<typeof visibleTurns>;

export function substantiveOperationCount(
  s: Store,
  conversationId: string,
  runIds: string[],
): number {
  if (!runIds.length) return 0;
  const row = s.db
    .prepare(
      `SELECT count(*) AS n FROM items
       WHERE kind='operation' AND conversation=?
         AND json_extract(payload,'$.runId') IN (SELECT value FROM json_each(?))
         AND coalesce(json_extract(payload,'$.title'), '') NOT IN ('think', 'plan')`,
    )
    .get(conversationId, JSON.stringify(runIds)) as { n?: number } | undefined;
  return Number(row?.n ?? 0);
}

export function isReviewSubstantive(
  s: Store,
  conversation: Item,
  runIds: string[],
  hasFriction = false,
): boolean {
  if (!runIds.length) return false;
  if (hasFriction) return true;
  if (substantiveOperationCount(s, conversation.id, runIds) > 0) return true;
  let totalChars = 0;
  for (const { input, answer } of visibleTurns(s, conversation, runIds)) {
    totalChars += input.text.trim().length + answer.text.trim().length;
    if (totalChars >= 600) return true;
  }
  return false;
}
