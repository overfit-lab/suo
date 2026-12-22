import type { Life } from "../core/life.ts";
import type { Item } from "../contracts/index.ts";
import { entries } from "../behavior/root.ts";
import { sources, visibleTurns, writable } from "./state.ts";
import { permitted } from "./review.ts";

export type Stage = "quiet_review" | "dreaming";
export type Job = ReturnType<typeof prepare>;

function prepare(work: Life, now: number, conversation: Item, state: Item) {
  const { s } = work;
  const definition = work.tree.root();
  const allowed =
    writable(s, conversation) &&
    conversation.projectId === state.project &&
    !s.byStatus("learningReport", "running").length &&
    (!conversation.projectId ||
      s.get(conversation.projectId)?.proactive !== "off") &&
    !s.byStatus("approval", "pending", conversation.id).length;
  const fields = allowed ? sources(s, conversation.id, now) : [];
  const history = allowed;
  const memory = fields.includes("memory");
  const turns = history ? visibleTurns(s, state, conversation) : [];
  const pressure =
    memory && state.changes?.length
      ? work.memory.pressure(conversation.id, state.changes)
      : undefined;
  const agents = new Set(allowed ? work.runtime.agents(true) : []);
  const select = (stage: Stage) => {
    const selected = [...entries(definition)].find(
      (node) => node.builtin === stage,
    )?.agent;
    const agent =
      selected || conversation.backend || s.prefs()["agent.default"];
    const backend =
      agents.has(agent) &&
      permitted(work, conversation.id, "agent_run", {
        agent,
        event: stage,
      })
        ? agent
        : "";
    return { backend, model: selected ? undefined : conversation.model };
  };
  const review = select("quiet_review");
  const facts = {
    busy: !!(work.active.size || work.live.size),
    learning: {
      allowed,
      pendingReview: !!state.reviewPending,
      reviewAvailable: !!review.backend,
      turns: turns.length,
      memories: pressure?.count ?? 0,
      pressure: (pressure?.pressure ?? 0) * 100,
    },
  };
  return {
    conversation,
    state,
    turns,
    memory,
    history,
    limits: definition.limits,
    select,
    facts,
  };
}

function nodeEnabled(
  node: { id?: string; enabled?: boolean; children?: unknown[] },
  id: string,
): boolean {
  if (node.enabled === false) return false;
  if (node.id === id) return true;
  return (node.children ?? []).some((child) =>
    nodeEnabled(child as { id?: string; enabled?: boolean; children?: unknown[] }, id),
  );
}

function ready(job: Job, canReview: boolean, canDream: boolean) {
  const { learning } = job.facts;
  const { limits } = job;
  if (!learning.allowed) return false;
  if (
    canReview &&
    learning.pendingReview &&
    learning.reviewAvailable &&
    learning.turns > 0
  )
    return true;
  return (
    canDream &&
    (learning.turns >= limits.turns ||
      learning.memories >= limits.memories ||
      (learning.memories > 0 && learning.pressure >= limits.pressure))
  );
}

export function selectLearningJob(work: Life, now: number): Job | undefined {
  const { s } = work;
  const definition = work.tree.root();
  const canReview = nodeEnabled(definition, "quiet_review");
  const canDream = nodeEnabled(definition, "dreaming");
  let fallback: Job | undefined;
  for (const state of s.byStatus("learningState", "pending", undefined, now)) {
    const conversation = s.get(String(state.conversationId));
    if (!conversation) continue;
    const job = prepare(work, now, conversation, state);
    if (ready(job, canReview, canDream)) return job;
    if (!fallback && job.facts.learning.allowed) fallback = job;
  }
  return fallback;
}

export function learningFacts(
  work: Life,
  now: number,
  job = selectLearningJob(work, now),
) {
  return (
    job?.facts ?? {
      busy: !!(work.active.size || work.live.size),
      learning: {
        allowed: false,
        pendingReview: false,
        reviewAvailable: false,
        turns: 0,
        memories: 0,
        pressure: 0,
      },
    }
  );
}
