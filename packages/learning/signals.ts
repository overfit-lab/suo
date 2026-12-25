import type { Item } from "../contracts/index.ts";
import type { Store } from "../storage/index.ts";
import { learningStateId } from "./identity.ts";
import { mergeIds, saveState, writable } from "./state.ts";

export const LEARNING_GLOBAL_ID = "learning_global";
const MAX_ISSUES = 20;
const MAX_FRICTIONS = 30;
const IGNORED_NOTICE_AGE_MS = 48 * 3600 * 1000;

export function lastTreeEvolutionAt(s: Store): number {
  const row = s.get(LEARNING_GLOBAL_ID);
  return typeof row?.lastTreeEvolutionAt === "number"
    ? row.lastTreeEvolutionAt
    : 0;
}

export function recordTreeEvolution(s: Store, at = Date.now()) {
  const existing = s.get(LEARNING_GLOBAL_ID);
  s.put(
    "learningState",
    {
      ...existing,
      conversationId: "",
      status: "waiting",
      lastTreeEvolutionAt: at,
    },
    LEARNING_GLOBAL_ID,
  );
}

export function rememberTaskCompleted(s: Store, task: Item) {
  if (!task.conversationId) return;
  const conversation = s.get(String(task.conversationId));
  if (!conversation || !writable(s, conversation)) return;
  const old = s.get(learningStateId(conversation.id, conversation.projectId));
  const skillTasks = mergeIds(old?.skillTasks ?? [], [task.id], "turns");
  const globalTasks = mergeIds(old?.globalTasks ?? [], [task.id], "turns");
  saveState(s, conversation, {
    skillTasks,
    globalTasks,
    settledAt: old?.settledAt ?? Date.now(),
    skill_extraction: undefined,
    tree_evolution: undefined,
  });
}

export function rememberSkillIssue(
  s: Store,
  conversationId: string,
  skillId: string,
  reason: string,
) {
  const conversation = s.get(conversationId);
  if (!conversation || !writable(s, conversation)) return;
  const old = s.get(learningStateId(conversation.id, conversation.projectId));
  const prev: Array<{ skillId: string; reason: string; at: number }> =
    Array.isArray(old?.skillIssues) ? old.skillIssues : [];
  const next = [
    ...prev.filter((item) => !(item.skillId === skillId && item.reason === reason)),
    { skillId, reason: reason.slice(0, 200), at: Date.now() },
  ].slice(-MAX_ISSUES);
  saveState(s, conversation, {
    skillIssues: next,
    settledAt: old?.settledAt ?? Date.now(),
    skill_extraction: undefined,
  });
}

export function rememberFriction(
  s: Store,
  conversationId: string,
  kind: "rewind" | "approval_denied",
  ref: string,
) {
  const conversation = s.get(conversationId);
  if (!conversation || !writable(s, conversation)) return;
  const old = s.get(learningStateId(conversation.id, conversation.projectId));
  const prev: Array<{ kind: string; ref: string; at: number }> = Array.isArray(
    old?.frictions,
  )
    ? old.frictions
    : [];
  if (prev.some((item) => item.kind === kind && item.ref === ref)) return;
  const next = [...prev, { kind, ref, at: Date.now() }].slice(-MAX_FRICTIONS);
  saveState(s, conversation, {
    frictions: next,
    settledAt: old?.settledAt ?? Date.now(),
    tree_evolution: undefined,
  });
  if (kind === "rewind" && old?.latestRun) {
    const recentSkillRun = s
      .all("skillRun", conversation.id, 10)
      .find((row) => row.runId === old.latestRun && row.skill);
    if (recentSkillRun?.skill) {
      rememberSkillIssue(
        s,
        conversation.id,
        String(recentSkillRun.skill),
        "rewind_after_skill",
      );
    }
  }
}

export function rememberPreLoss(s: Store, conversationId: string) {
  const conversation = s.get(conversationId);
  if (!conversation || !writable(s, conversation, true)) return;
  const old = s.get(learningStateId(conversation.id, conversation.projectId));
  if (!old?.reviewRuns?.length && !old?.changes?.length) return;
  saveState(s, conversation, {
    preLoss: true,
    memory_consolidation: undefined,
  });
  s.events.emit("schedule.wakeup");
}

export function ignoredNoticeCount(s: Store, now: number): number {
  const cutoff = now - IGNORED_NOTICE_AGE_MS;
  const row = s.db
    .prepare(
      `SELECT count(*) AS n FROM items
       WHERE kind='inbox'
         AND coalesce(json_extract(payload,'$.read'), 0) = 0
         AND cast(json_extract(payload,'$.created') AS INTEGER) <= ?`,
    )
    .get(cutoff) as { n?: number } | undefined;
  return Number(row?.n ?? 0);
}

export function attachLearningListeners(s: Store) {
  const onEvent = (event: {
    type?: string;
    conversationId?: string;
    ref?: string;
  }) => {
    if (!event?.type || !event.ref) return;
    if (event.type === "task.updated") {
      const task = s.get(event.ref);
      if (task?.kind === "task" && task.status === "completed")
        rememberTaskCompleted(s, task);
    } else if (
      event.type === "skillRun.created" ||
      event.type === "skillRun.updated"
    ) {
      const row = s.get(event.ref);
      if (
        row?.kind === "skillRun" &&
        !row.trial &&
        (row.status !== "completed" || row.checked === false) &&
        row.conversationId &&
        row.skill
      )
        rememberSkillIssue(
          s,
          String(row.conversationId),
          String(row.skill),
          String(row.error || row.status || "failed"),
        );
    } else if (event.type === "approval.updated") {
      const row = s.get(event.ref);
      if (row?.kind === "approval" && row.status === "denied" && row.conversationId)
        rememberFriction(s, String(row.conversationId), "approval_denied", row.id);
    }
  };
  const onRewound = (payload: { conversationId?: string; through?: number }) => {
    if (payload?.conversationId)
      rememberFriction(
        s,
        payload.conversationId,
        "rewind",
        `${payload.through ?? 0}:${Date.now()}`,
      );
  };
  const onCleared = (payload: { conversationId?: string }) => {
    if (payload?.conversationId) rememberPreLoss(s, payload.conversationId);
  };
  const onArchived = (payload: { conversationId?: string }) => {
    if (payload?.conversationId) rememberPreLoss(s, payload.conversationId);
  };
  s.events.on("event", onEvent);
  s.events.on("conversation.rewound", onRewound);
  s.events.on("conversation.cleared", onCleared);
  s.events.on("conversation.archived", onArchived);
  return () => {
    s.events.off("event", onEvent);
    s.events.off("conversation.rewound", onRewound);
    s.events.off("conversation.cleared", onCleared);
    s.events.off("conversation.archived", onArchived);
  };
}
