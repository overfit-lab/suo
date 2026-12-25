import { mainConversationId } from "../contracts/conversation.ts";
import { entries } from "../behavior/root.ts";
import type { Item } from "../contracts/index.ts";
import type { Stage } from "../contracts/learning.ts";
import { experiences } from "./curation.ts";
import type { LearningHost } from "./types.ts";
import { outstanding } from "./batches.ts";
import { learningStateId } from "./identity.ts";
import { permitted } from "./review.ts";
import { sources, visibleRunIds, writable } from "./state.ts";

export type Job = NonNullable<ReturnType<typeof prepare>>;

function elapsed(now: number, since: number) {
  return Math.max(0, now - since) / 1000;
}

export function idleSeconds(work: LearningHost, now: number) {
  const last = work.s.db
    .prepare(
      `SELECT max(CASE kind WHEN 'conversation' THEN json_extract(payload,'$.activity')
      ELSE json_extract(payload,'$.settledAt') END) AS activity
     FROM items WHERE kind IN ('conversation','learningState')`,
    )
    .get();
  return elapsed(now, Number(last?.activity ?? now));
}

export function eligible(work: LearningHost, conversation: Item, project: string) {
  const { s } = work;
  return (
    !work.closed &&
    writable(s, conversation) &&
    conversation.projectId === project &&
    (!project || s.get(project)?.proactive !== "off") &&
    !s.byStatus("approval", "pending", conversation.id).length
  );
}

export function prepare(
  work: LearningHost,
  now: number,
  state: Item,
  idle = idleSeconds(work, now),
) {
  const { s } = work;
  const conversation = s.get(state.conversationId);
  if (!conversation || !eligible(work, conversation, state.project)) return;
  const active = outstanding(s);
  if (active.some((row) => row.conversationId === conversation.id)) return;
  const definition = work.tree.root();
  const nodes = [...entries(definition)];
  const select = (stage: Stage) => {
    const node = nodes.find((node) => node.builtin === stage);
    const configured = node?.agent;
    const agent =
      configured || conversation.backend || s.prefs()["agent.default"];
    const backend =
      work.runtime.agents(true).includes(agent) &&
      permitted(work, conversation.id, "agent_run", {
        agent,
        event: stage,
      })
        ? agent
        : "";
    return {
      backend,
      model: configured ? node?.model : conversation.model,
      effort: node?.effort,
    };
  };
  const memory = sources(s, conversation.id, now).includes("memory");
  const runs: string[] = state.runs ?? [];
  const reviewRuns: string[] = state.reviewRuns ?? [];
  const candidates = new Set([...runs, ...reviewRuns]);
  const visible = new Set(visibleRunIds(s, conversation, [...candidates]));
  const turnIds = runs.filter((id) => visible.has(id));
  const reviewIds = reviewRuns.filter((id) => visible.has(id));
  const pressure =
    memory && state.changes.length
      ? work.memory.pressure(conversation.id, state.changes)
      : undefined;
  const pendingReview =
    memory &&
    (reviewIds.length > 0 || !!pressure?.count) &&
    (state.memory_consolidation?.at ?? 0) <= now;
  const review =
    pendingReview && reviewIds.length
      ? select("memory_consolidation")
      : undefined;
  const evolutionAvailable =
    turnIds.length > 0 &&
    (state.tree_evolution?.at ?? 0) <= now &&
    (state.tree_evolution?.attempts ?? 0) < 2 &&
    !active.some((row) => row.stage === "tree_evolution");
  const exclude = new Set(
    nodes
      .filter((node) => conversation.id !== mainConversationId && node.rule)
      .map((node) => node.id),
  );
  const learning = {
    allowed: true,
    pendingReview,
    evolutionAvailable,
    chatBusy: work.live.has(conversation.id),
    reviewAvailable: !reviewIds.length || !!review?.backend,
    uncurated: experiences(state, turnIds).pending.length,
    sinceCuration: elapsed(now, state.curatedAt ?? 0),
    idleSeconds: idle,
    quietSeconds: elapsed(
      now,
      Math.max(
        state.settledAt ?? 0,
        state.changedAt ?? 0,
        conversation.activity ?? 0,
      ),
    ),
    reviewTurns: reviewIds.length,
    turns: turnIds.length,
    memories: pressure?.count ?? 0,
    pressure: (pressure?.pressure ?? 0) * 100,
  };
  return {
    conversation,
    state,
    turnIds,
    reviewIds,
    memory,
    exclude,
    facts: { busy: busy(work), learning },
    limits: definition.limits,
    select: (stage: Stage) =>
      stage === "memory_consolidation"
        ? (review ?? { backend: "", model: undefined, effort: undefined })
        : select(stage),
  };
}

function busy(work: LearningHost) {
  return (
    !!work.live.size ||
    [...work.active.values()].some(
      (controller) => !work.maintenance.owns(controller),
    )
  );
}

export function idleFacts(work: LearningHost, conversation: Item, idle: number) {
  return {
    busy: busy(work),
    learning: {
      allowed: false,
      chatBusy: work.live.has(conversation.id),
      pendingReview: false,
      reviewAvailable: false,
      evolutionAvailable: false,
      uncurated: 0,
      sinceCuration: 0,
      idleSeconds: idle,
      quietSeconds: 0,
      reviewTurns: 0,
      turns: 0,
      memories: 0,
      pressure: 0,
    },
  };
}

export function learningFacts(work: LearningHost, now: number, conversationId: string) {
  const conversation = work.s.need(conversationId, "conversation");
  const state = work.s.get(
    learningStateId(conversationId, conversation.projectId),
  );
  return (
    (state && prepare(work, now, state)?.facts) ??
    idleFacts(work, conversation, idleSeconds(work, now))
  );
}
