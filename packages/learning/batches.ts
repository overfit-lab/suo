import { ensure, type Store } from "../storage/index.ts";
import type { Item } from "../contracts/index.ts";
import type { Job, GlobalStateSlice } from "./schedule.ts";
import { learningNodeNames, type Stage } from "../contracts/learning.ts";
import { LEARNING_GLOBAL_ID } from "./signals.ts";
import { mergeIds, saveState, visibleRunIds, writable } from "./state.ts";
import { learningCapabilities } from "../contracts/policies.ts";

export function outstanding(store: Store, conversationId?: string) {
  return ["queued", "running"].flatMap((status) =>
    store.byStatus("learningReport", status, conversationId),
  );
}

export function claim(store: Store, job: Job, stage: Stage, backend: string) {
  const { state, conversation } = job;
  const isMemory = stage === "memory_consolidation";
  const isSkill = stage === "skill_extraction";
  const isTree = stage === "tree_evolution";
  const sources = isMemory
    ? job.reviewIds
    : isSkill
      ? job.skillIds
      : job.turnIds;
  const last = sources.at(-1);
  return store.tx(() => {
    const current = store.need(conversation.id, "conversation");
    ensure(
      current.projectId === state.project &&
        writable(store, current, Boolean(state.preLoss && isMemory)) &&
        store.need(state.id).revision === state.revision &&
        !outstanding(store).some(
          (row) =>
            row.conversationId === conversation.id ||
            ((isSkill || isTree) && row.stage === stage),
        ),
      "学习任务已更新",
    );
    const { learning } = job.facts;
    ensure(
      isTree
        ? learning.evolutionAvailable
        : isSkill
          ? learning.skillAvailable
          : learning.pendingReview && learning.reviewAvailable,
      "请选择待处理的学习任务",
    );
    let consumedStates: GlobalStateSlice[] = [];
    if (isMemory) {
      saveState(store, current, {
        reviewRuns: [],
        changes: [],
        preLoss: false,
        memory_consolidation: undefined,
      });
    } else if (isSkill) {
      saveState(store, current, {
        skillRuns: [],
        skillTasks: [],
        skillIssues: [],
        skill_extraction: undefined,
      });
    } else {
      consumedStates = job.globalSlices;
      for (const slice of consumedStates) {
        const target = store.get(slice.conversationId);
        if (!target) continue;
        saveState(store, target, {
          runs: [],
          globalTasks: [],
          frictions: [],
          tree_evolution: undefined,
        });
      }
      if (!consumedStates.some((slice) => slice.stateId === state.id)) {
        saveState(store, current, {
          runs: [],
          globalTasks: [],
          frictions: [],
          tree_evolution: undefined,
        });
      }
    }
    return store.put("learningReport", {
      conversationId: conversation.id,
      stateId: state.id,
      title: learningNodeNames[stage],
      stage,
      status: "queued",
      backend,
      messageId: last && store.need(last, "run").messageId,
      sources,
      changes: isMemory ? state.changes : [],
      skillTasks: isSkill ? job.skillTasks : [],
      skillIssues: isSkill ? job.skillIssues : [],
      consumedStates: isTree ? consumedStates : [],
      preLoss: isMemory ? Boolean(state.preLoss) : false,
      attempts: state[stage]?.attempts ?? 0,
    });
  });
}

export function restoreBatch(store: Store, report: Item, failed = false) {
  const conversation = store.get(report.conversationId);
  const state = report.stateId && store.get(report.stateId);
  const stage = report.stage as Stage;
  const attempts = failed ? (report.attempts ?? 0) + 1 : (report.attempts ?? 0);
  if (stage === "tree_evolution" && Array.isArray(report.consumedStates) && report.consumedStates.length) {
    for (const slice of report.consumedStates as GlobalStateSlice[]) {
      const target = store.get(slice.conversationId);
      const targetState = store.get(slice.stateId);
      if (!target || !targetState || target.projectId !== targetState.project)
        continue;
      const visible = visibleRunIds(store, target, slice.runs ?? []);
      const newer = (targetState.runs?.length ?? 0) > 0;
      saveState(store, target, {
        runs: mergeIds(visible, targetState.runs ?? [], "turns"),
        globalTasks: mergeIds(
          slice.globalTasks ?? [],
          targetState.globalTasks ?? [],
          "turns",
        ),
        frictions: [
          ...(slice.frictions ?? []),
          ...(targetState.frictions ?? []),
        ].slice(-30),
        tree_evolution: newer
          ? undefined
          : { attempts, at: failed ? Date.now() + 60000 : 0 },
      });
    }
    return;
  }
  if (!conversation || !state || conversation.projectId !== state.project)
    return;
  const isMemory = stage === "memory_consolidation";
  const isSkill = stage === "skill_extraction";
  if (
    isMemory &&
    ((failed && attempts >= 2) ||
      !learningCapabilities(store.prefs()["learning.mode"]).author)
  )
    return;
  const field = isMemory ? "reviewRuns" : isSkill ? "skillRuns" : "runs";
  const newer =
    (state[field]?.length ?? 0) > 0 || (isMemory && state.changes.length > 0);
  const visible = visibleRunIds(store, conversation, report.sources ?? []);
  saveState(store, conversation, {
    [field]: mergeIds(visible, state[field] ?? [], "turns"),
    ...(isMemory && report.changes?.length
      ? { changes: mergeIds(report.changes, state.changes, "memories") }
      : {}),
    ...(isMemory && report.preLoss ? { preLoss: true } : {}),
    ...(isSkill && report.skillTasks?.length
      ? {
          skillTasks: mergeIds(
            report.skillTasks,
            state.skillTasks ?? [],
            "turns",
          ),
        }
      : {}),
    ...(isSkill && report.skillIssues?.length
      ? {
          skillIssues: [
            ...report.skillIssues,
            ...(state.skillIssues ?? []),
          ].slice(-20),
        }
      : {}),
    [stage]: newer
      ? undefined
      : { attempts, at: failed ? Date.now() + 60000 : 0 },
  });
}

export function refreshLearning(store: Store) {
  const enabled = learningCapabilities(store.prefs()["learning.mode"]).author;
  for (const row of store.byStatus("learningState", "pending")) {
    if (row.id === LEARNING_GLOBAL_ID || !Array.isArray(row.reviewRuns))
      continue;
    if (!enabled && row.reviewRuns.length)
      saveState(
        store,
        { id: row.conversationId, projectId: row.project },
        { reviewRuns: [], preLoss: false, memory_consolidation: undefined },
      );
    if (enabled && row.skill_extraction?.attempts >= 2)
      store.patch(row.id, { skill_extraction: undefined });
    if (enabled && row.tree_evolution?.attempts >= 2)
      store.patch(row.id, { tree_evolution: undefined });
  }
}

export function recoverLearning(store: Store) {
  for (const report of outstanding(store)) {
    restoreBatch(store, report);
    store.patch(report.id, {
      status: "interrupted",
      summary: "上次学习已中断",
    });
  }
  if (!learningCapabilities(store.prefs()["learning.mode"]).author)
    refreshLearning(store);
}
