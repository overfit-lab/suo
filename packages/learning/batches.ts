import { ensure, type Store } from "../storage/index.ts";
import type { Item } from "../contracts/index.ts";
import type { Job } from "./schedule.ts";
import { learningNodeNames, type Stage } from "../contracts/learning.ts";
import { mergeIds, saveState, visibleRunIds, writable } from "./state.ts";
import { learningCapabilities } from "../contracts/policies.ts";
import { learningStateId, renamedStages } from "./identity.ts";

export function outstanding(store: Store, conversationId?: string) {
  return ["queued", "running"].flatMap((status) =>
    store.byStatus("learningReport", status, conversationId),
  );
}

export function claim(store: Store, job: Job, stage: Stage, backend: string) {
  const { state, conversation } = job;
  const evolution = stage === "tree_evolution";
  const sources = evolution ? job.turnIds : job.reviewIds;
  const last = sources.at(-1);
  return store.tx(() => {
    const current = store.need(conversation.id, "conversation");
    ensure(
      current.projectId === state.project &&
        writable(store, current) &&
        store.need(state.id).revision === state.revision &&
        !outstanding(store).some(
          (row) =>
            row.conversationId === conversation.id ||
            (evolution && row.stage === stage),
        ),
      "学习任务已更新",
    );
    const { learning } = job.facts;
    ensure(
      evolution
        ? learning.evolutionAvailable
        : learning.pendingReview && learning.reviewAvailable,
      "请选择待处理的学习任务",
    );
    saveState(
      store,
      current,
      evolution
        ? { runs: [], tree_evolution: undefined }
        : { reviewRuns: [], changes: [], memory_consolidation: undefined },
    );
    return store.put("learningReport", {
      conversationId: conversation.id,
      stateId: state.id,
      title: learningNodeNames[stage],
      stage,
      status: "queued",
      backend,
      messageId: last && store.need(last, "run").messageId,
      sources,
      changes: evolution ? [] : state.changes,
      attempts: state[stage]?.attempts ?? 0,
    });
  });
}

export function restoreBatch(store: Store, report: Item, failed = false) {
  const conversation = store.get(report.conversationId);
  const state = report.stateId && store.get(report.stateId);
  if (!conversation || !state || conversation.projectId !== state.project)
    return;
  const evolution = report.stage === "tree_evolution";
  const field = evolution ? "runs" : "reviewRuns";
  const newer = state[field].length || (!evolution && state.changes.length);
  const attempts = failed ? report.attempts + 1 : report.attempts;
  if (
    !evolution &&
    ((failed && attempts >= 2) ||
      !learningCapabilities(store.prefs()["learning.mode"]).author)
  )
    return;
  const visible = visibleRunIds(store, conversation, report.sources);
  saveState(store, conversation, {
    [field]: mergeIds(visible, state[field], "turns"),
    ...(report.changes?.length
      ? { changes: mergeIds(report.changes, state.changes, "memories") }
      : {}),
    [report.stage]: newer
      ? undefined
      : {
          attempts,
          at: failed ? Date.now() + 60000 : 0,
        },
  });
}

export function refreshLearning(store: Store) {
  const enabled = learningCapabilities(store.prefs()["learning.mode"]).author;
  for (const row of store.byStatus("learningState", "pending")) {
    if (!Array.isArray(row.reviewRuns)) continue;
    if (!enabled && row.reviewRuns.length)
      saveState(
        store,
        { id: row.conversationId, projectId: row.project },
        { reviewRuns: [], memory_consolidation: undefined },
      );
    if (enabled && row.tree_evolution?.attempts >= 2)
      store.patch(row.id, { tree_evolution: undefined });
  }
}

export function recoverLearning(store: Store) {
  const states = store.all("learningState");
  for (const state of states) {
    for (const [old, stage] of renamedStages) {
      if (state[old])
        store.patch(state.id, {
          [old]: undefined,
          [stage]: state[stage] ?? state[old],
        });
    }
  }
  const previous = states.filter((row) => !Array.isArray(row.reviewRuns));
  for (const row of previous) {
    const conversation = { id: row.conversationId, projectId: row.project };
    const target = learningStateId(conversation.id, conversation.projectId);
    if (row.id !== target) continue;
    const reports = store.all("learningReport", row.conversationId);
    const reviewed = new Set(
      reports
        .filter(
          (report) =>
            (renamedStages.get(report.stage) ?? report.stage) ===
              "memory_consolidation" && report.status === "completed",
        )
        .flatMap((report) => report.sources),
    );
    const runs: string[] = row.runs ?? [];
    saveState(store, conversation, {
      runs,
      latestRun: runs.at(-1),
      settledAt: store.get(runs.at(-1) ?? "")?.updated,
      reviewRuns:
        row.reviewPending || row.status === "done" || row.status === "running"
          ? runs.filter((id) => !reviewed.has(id))
          : [],
      reviewPending: undefined,
      scope: undefined,
      at: undefined,
      attempts: undefined,
    });
  }
  for (const row of previous) {
    const conversation = { id: row.conversationId, projectId: row.project };
    const id = learningStateId(conversation.id, conversation.projectId);
    if (id === row.id) continue;
    const target = store.get(id);
    saveState(store, conversation, {
      changes: mergeIds(row.changes ?? [], target?.changes ?? [], "memories"),
    });
    store.del(row.id);
  }
  for (const report of outstanding(store)) {
    report.stage = renamedStages.get(report.stage) ?? report.stage;
    restoreBatch(store, report);
    store.patch(report.id, {
      status: "interrupted",
      summary: "上次学习已中断",
    });
  }
  if (!learningCapabilities(store.prefs()["learning.mode"]).author)
    refreshLearning(store);
}
