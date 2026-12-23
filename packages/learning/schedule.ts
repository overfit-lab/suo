import { entries } from "../behavior/root.ts";
import type { Item } from "../contracts/index.ts";
import type { Life } from "../core/life.ts";
import { outstanding } from "./batches.ts";
import { learningStateId } from "./identity.ts";
import { permitted } from "./review.ts";
import { sources, visibleTurns, writable } from "./state.ts";

export type Stage = "quiet_review" | "dreaming";
export type Job = NonNullable<ReturnType<typeof prepare>>;

export function eligible(work: Life, conversation: Item, project: string) {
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
  work: Life,
  now: number,
  state: Item,
  reviewOnly = false,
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
  const turns = visibleTurns(s, state, conversation);
  const reviewTurns = visibleTurns(s, state, conversation, state.reviewRuns);
  const pressure =
    memory && state.changes.length
      ? work.memory.pressure(conversation.id, state.changes)
      : undefined;
  const pendingReview =
    reviewTurns.length > 0 && (state.quiet_review?.at ?? 0) <= now;
  const review = pendingReview ? select("quiet_review") : undefined;
  const dreamAvailable =
    !reviewOnly &&
    (turns.length > 0 || !!pressure?.count) &&
    (state.dreaming?.at ?? 0) <= now &&
    (state.dreaming?.attempts ?? 0) < 2 &&
    !active.some((row) => row.stage === "dreaming");
  const exclude = new Set(
    nodes
      .filter((node) => conversation.id !== "main" && node.rule)
      .map((node) => node.id),
  );
  const learning = {
    allowed: true,
    pendingReview,
    dreamAvailable,
    chatBusy: work.live.has(conversation.id),
    reviewAvailable: !!review?.backend,
    quietSeconds:
      Math.max(
        0,
        now - Math.max(state.settledAt ?? 0, conversation.activity ?? 0),
      ) / 1000,
    reviewTurns: reviewTurns.length,
    turns: turns.length,
    memories: pressure?.count ?? 0,
    pressure: (pressure?.pressure ?? 0) * 100,
  };
  return {
    conversation,
    state,
    turns,
    reviewTurns,
    memory,
    exclude,
    facts: { busy: busy(work), learning },
    limits: definition.limits,
    select: (stage: Stage) =>
      stage === "quiet_review" && review ? review : select(stage),
  };
}

function busy(work: Life) {
  return (
    !!work.live.size ||
    [...work.active.values()].some(
      (controller) => !work.maintenance.owns(controller),
    )
  );
}

export function idleFacts(work: Life, conversationId: string) {
  return {
    busy: busy(work),
    learning: {
      allowed: false,
      chatBusy: work.live.has(conversationId),
      pendingReview: false,
      reviewAvailable: false,
      dreamAvailable: false,
      quietSeconds: 0,
      reviewTurns: 0,
      turns: 0,
      memories: 0,
      pressure: 0,
    },
  };
}

export function learningFacts(work: Life, now: number, conversationId: string) {
  const conversation = work.s.need(conversationId, "conversation");
  const state = work.s.get(
    learningStateId(conversationId, conversation.projectId),
  );
  return (
    (state && prepare(work, now, state)?.facts) ??
    idleFacts(work, conversationId)
  );
}
