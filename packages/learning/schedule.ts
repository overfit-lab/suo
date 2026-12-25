import { mainConversationId } from "../contracts/conversation.ts";
import { entries } from "../behavior/root.ts";
import type { Item } from "../contracts/index.ts";
import type { Stage } from "../contracts/learning.ts";
import { experiences } from "./curation.ts";
import type { LearningHost } from "./types.ts";
import { outstanding } from "./batches.ts";
import { learningStateId } from "./identity.ts";
import { permitted } from "./review.ts";
import {
  ignoredNoticeCount,
  lastTreeEvolutionAt,
  LEARNING_GLOBAL_ID,
} from "./signals.ts";
import {
  isReviewSubstantive,
  sources,
  substantiveOperationCount,
  visibleRunIds,
  writable,
} from "./state.ts";

export type Job = NonNullable<ReturnType<typeof prepare>>;

export interface GlobalStateSlice {
  stateId: string;
  conversationId: string;
  project: string;
  runs: string[];
  globalTasks: string[];
  frictions: Array<{ kind: string; ref: string; at: number }>;
}

function elapsed(now: number, since: number) {
  return Math.max(0, now - since) / 1000;
}

export function idleSeconds(work: LearningHost, now: number) {
  const last = work.s.db
    .prepare(
      `SELECT max(CASE kind WHEN 'conversation' THEN json_extract(payload,'$.activity')
      ELSE json_extract(payload,'$.settledAt') END) AS activity
     FROM items WHERE kind IN ('conversation','learningState') AND id != ?`,
    )
    .get(LEARNING_GLOBAL_ID);
  return elapsed(now, Number(last?.activity ?? now));
}

export function eligible(
  work: LearningHost,
  conversation: Item,
  project: string,
  allowArchivedPreLoss = false,
) {
  const { s } = work;
  return (
    !work.closed &&
    writable(s, conversation, allowArchivedPreLoss) &&
    conversation.projectId === project &&
    (!project || s.get(project)?.proactive !== "off") &&
    !s.byStatus("approval", "pending", conversation.id).length
  );
}

function globalSlices(work: LearningHost): GlobalStateSlice[] {
  const { s } = work;
  const slices: GlobalStateSlice[] = [];
  for (const row of s.byStatus("learningState", "pending")) {
    if (row.id === LEARNING_GLOBAL_ID || !row.conversationId) continue;
    const conversation = s.get(String(row.conversationId));
    if (!conversation || !eligible(work, conversation, row.project)) continue;
    const runs = visibleRunIds(s, conversation, row.runs ?? []);
    const globalTasks: string[] = Array.isArray(row.globalTasks)
      ? row.globalTasks
      : [];
    const frictions: Array<{ kind: string; ref: string; at: number }> =
      Array.isArray(row.frictions) ? row.frictions : [];
    if (!runs.length && !globalTasks.length && !frictions.length) continue;
    slices.push({
      stateId: row.id,
      conversationId: conversation.id,
      project: row.project,
      runs,
      globalTasks,
      frictions,
    });
  }
  return slices;
}

export function prepare(
  work: LearningHost,
  now: number,
  state: Item,
  idle = idleSeconds(work, now),
) {
  const { s } = work;
  const conversation = s.get(state.conversationId);
  const allowArchivedPreLoss = Boolean(state.preLoss);
  if (
    !conversation ||
    !eligible(work, conversation, state.project, allowArchivedPreLoss)
  )
    return;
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
  const skillRuns: string[] = state.skillRuns ?? [];
  const candidates = new Set([...runs, ...reviewRuns, ...skillRuns]);
  const visible = new Set(visibleRunIds(s, conversation, [...candidates]));
  const turnIds = runs.filter((id) => visible.has(id));
  const reviewIds = reviewRuns.filter((id) => visible.has(id));
  const skillIds = skillRuns.filter((id) => visible.has(id));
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
  const skillTasks: string[] = Array.isArray(state.skillTasks)
    ? state.skillTasks
    : [];
  const skillIssues: Array<{ skillId: string; reason: string; at: number }> =
    Array.isArray(state.skillIssues) ? state.skillIssues : [];
  const skillActions = substantiveOperationCount(s, conversation.id, skillIds);
  const skillChoice =
    !conversation.archived &&
    (skillIds.length > 0 || skillTasks.length > 0 || skillIssues.length > 0)
      ? select("skill_extraction")
      : undefined;
  const skillAvailable =
    !conversation.archived &&
    (skillIds.length > 0 || skillTasks.length > 0 || skillIssues.length > 0) &&
    (state.skill_extraction?.at ?? 0) <= now &&
    (state.skill_extraction?.attempts ?? 0) < 2 &&
    !active.some((row) => row.stage === "skill_extraction") &&
    !!skillChoice?.backend;

  const slices = conversation.archived ? [] : globalSlices(work);
  const globalTurns = slices.reduce((sum, slice) => sum + slice.runs.length, 0);
  const globalTasks = slices.reduce(
    (sum, slice) => sum + slice.globalTasks.length,
    0,
  );
  const frictionCount =
    slices.reduce((sum, slice) => sum + slice.frictions.length, 0) +
    ignoredNoticeCount(s, now);
  const lastEvo = lastTreeEvolutionAt(s);
  const sinceTreeEvolution = lastEvo > 0 ? elapsed(now, lastEvo) : 86_400;
  const evolutionChoice =
    !conversation.archived &&
    (globalTurns > 0 || globalTasks > 0 || frictionCount > 0)
      ? select("tree_evolution")
      : undefined;
  const evolutionAvailable =
    !conversation.archived &&
    (globalTurns > 0 || globalTasks > 0 || frictionCount > 0) &&
    (state.tree_evolution?.at ?? 0) <= now &&
    (state.tree_evolution?.attempts ?? 0) < 2 &&
    !active.some((row) => row.stage === "tree_evolution") &&
    !!evolutionChoice?.backend;

  const exclude = new Set(
    nodes
      .filter((node) => conversation.id !== mainConversationId && node.rule)
      .map((node) => node.id),
  );
  const hasConversationFriction =
    (Array.isArray(state.frictions) && state.frictions.length > 0) ||
    skillTasks.length > 0;
  const reviewSubstantive = isReviewSubstantive(
    s,
    conversation,
    reviewIds,
    hasConversationFriction,
  );
  const preLossPending = Boolean(
    state.preLoss && (reviewIds.length > 0 || !!pressure?.count),
  );

  const learning = {
    allowed: true,
    pendingReview,
    preLossPending,
    reviewSubstantive,
    skillAvailable,
    skillTasks: skillTasks.length,
    skillActions,
    skillIssues: skillIssues.length,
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
    globalTurns,
    globalTasks,
    frictionCount,
    sinceTreeEvolution,
    memories: pressure?.count ?? 0,
    pressure: (pressure?.pressure ?? 0) * 100,
  };
  return {
    conversation,
    state,
    turnIds,
    reviewIds,
    skillIds,
    skillTasks,
    skillIssues,
    globalSlices: slices,
    memory,
    exclude,
    facts: { busy: busy(work), learning },
    limits: definition.limits,
    select: (stage: Stage) =>
      stage === "memory_consolidation"
        ? (review ?? { backend: "", model: undefined, effort: undefined })
        : stage === "skill_extraction"
          ? (skillChoice ?? select("skill_extraction"))
          : (evolutionChoice ?? select("tree_evolution")),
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
      preLossPending: false,
      reviewSubstantive: false,
      reviewAvailable: false,
      skillAvailable: false,
      skillTasks: 0,
      skillActions: 0,
      skillIssues: 0,
      evolutionAvailable: false,
      uncurated: 0,
      sinceCuration: 0,
      idleSeconds: idle,
      quietSeconds: 0,
      reviewTurns: 0,
      turns: 0,
      globalTurns: 0,
      globalTasks: 0,
      frictionCount: 0,
      sinceTreeEvolution: 0,
      memories: 0,
      pressure: 0,
    },
  };
}

export function learningFacts(
  work: LearningHost,
  now: number,
  conversationId: string,
) {
  const conversation = work.s.need(conversationId, "conversation");
  const state = work.s.get(
    learningStateId(conversationId, conversation.projectId),
  );
  return (
    (state && prepare(work, now, state)?.facts) ??
    idleFacts(work, conversation, idleSeconds(work, now))
  );
}
