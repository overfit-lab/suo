import { mainConversationId } from "../contracts/conversation.ts";
import { addAbortListener } from "node:events";
import { setImmediate as yieldToForeground } from "node:timers/promises";
import { clockTick } from "../behavior/clock.ts";
import type { Cycle } from "../behavior/execute.ts";
import type { Item } from "../contracts/index.ts";
import type { Stage } from "../contracts/learning.ts";
import { Budget } from "../autonomy/budget.ts";
import { err } from "../shared/primitives.ts";
import type { LearningHost } from "./types.ts";
import { ensure } from "../storage/index.ts";
import { claim, restoreBatch } from "./batches.ts";
import { distill } from "./compiler.ts";
import { consolidate, consolidateMemories } from "./consolidate.ts";
import { curate } from "./curation.ts";
import { learningStateId } from "./identity.ts";
import { LEARNING_GLOBAL_ID, recordTreeEvolution } from "./signals.ts";
import {
  outcomes,
  parseReview,
  prepareReview,
  reviewPrompt,
  type Outcomes,
} from "./review.ts";
import { idleFacts, idleSeconds, prepare, type Job } from "./schedule.ts";
import { snapshot } from "./snapshot.ts";
import { visibleTurns } from "./state.ts";

function summarize(result: Outcomes) {
  const counts = [
    [result.skills.length, "项技能"],
    [result.memories.length, "条记忆"],
    [result.rules.length, "条规则"],
    [result.archived.length, "条记忆已归档"],
    [result.disabled.length, "条规则已暂停"],
    [result.promoted.length, "项技能已验证"],
    [result.merged.length, "项技能已合并"],
    [result.duplicates.length, "项重复内容"],
    [result.rejected, "项建议已跳过"],
  ];
  return (
    counts
      .filter(([count]) => count)
      .map(([count, label]) => `${count} ${label}`)
      .join(" · ") || "已完成，暂无新建议"
  );
}

function learning(work: LearningHost, job: Job, now: number): Cycle {
  const { s, maintenance } = work;
  const { conversation, state } = job;
  const controller = new AbortController();
  const result = outcomes();
  let report: Item | undefined;
  let commit: (() => void) | undefined;
  let includeDistill = false;
  let incomplete = false;
  let reflectError: string | undefined;
  let batch: ReturnType<typeof snapshot> | undefined;

  const review = (stage: Stage, active: AbortSignal) => {
    ensure(!report, "请选择一项学习任务");
    const isMemory = stage === "memory_consolidation";
    const isTree = stage === "tree_evolution";
    const { backend, model, effort } = job.select(stage);
    const row = claim(s, job, stage, backend);
    report = row;
    batch = snapshot(work, job, row);
    const { input, memories, stats, turns, valid } = batch;
    const verify = () => {
      active.throwIfAborted();
      if (!valid()) controller.abort("stale");
      active.throwIfAborted();
    };
    return maintenance.submit(row, controller, valid, async () => {
      verify();
      s.patch(row.id, { status: "running", startedAt: Date.now() });
      const signal = AbortSignal.any([active, AbortSignal.timeout(120000)]);
      let proposals: ReturnType<typeof parseReview> | undefined;
      if (input) {
        const timeout = Promise.withResolvers<never>();
        const listener = addAbortListener(signal, () =>
          timeout.reject(signal.reason),
        );
        try {
          const response = await Promise.race([
            timeout.promise,
            work.runtime.reflect({
              backend,
              signal,
              runId: row.id,
              budget: new Budget(s, row.id, conversation.id, "autonomous"),
              selection: { model, effort, permission: "plan" },
              instruction: reviewPrompt(stage),
              input: JSON.stringify(input),
            }),
          ]);
          proposals = parseReview(response, stage);
        } catch (error) {
          if (isMemory || signal.aborted) throw error;
          incomplete = true;
          reflectError = err(error);
          console.error(`[learning] ${stage} reflect failed:`, reflectError);
        } finally {
          listener[Symbol.dispose]();
        }
      }
      signal.throwIfAborted();
      verify();
      const apply =
        input &&
        proposals &&
        (await prepareReview(
          work,
          row,
          input,
          memories,
          proposals,
          result,
          job.memory,
          signal,
        ));
      signal.throwIfAborted();
      commit = () => {
        apply?.();
        if (isMemory)
          return consolidateMemories(work, conversation.id, memories, result);
        if (!isTree) return;
        consolidate(work, conversation.id, result, stats);
        recordTreeEvolution(s, now);
        if (includeDistill) {
          const prior = visibleTurns(s, conversation, state.evidence ?? []);
          const evidence = distill(
            work,
            row,
            [...prior, ...turns],
            job.limits.matches,
            result,
            stats,
          );
          s.patch(state.id, { evidence });
        }
      };
    });
  };

  function interrupt(row: Item) {
    const cancelled = controller.signal.aborted;
    if (controller.signal.reason !== "stopped")
      restoreBatch(s, row, !cancelled);
    s.patch(row.id, {
      status: cancelled ? "cancelled" : "failed",
      summary: cancelled ? "已停止" : "学习未完成",
    });
  }

  return {
    controller,
    facts: job.facts,
    exclude: job.exclude,
    actions: {
      experience_curation: () => curate(s, state, job.turnIds, now),
      memory_consolidation: (signal) => review("memory_consolidation", signal),
      skill_extraction: (signal) => review("skill_extraction", signal),
      tree_evolution: (signal) => review("tree_evolution", signal),
      distill: () => {
        ensure(report?.stage === "tree_evolution", "请先整理经验");
        includeDistill = true;
      },
    },
    finish(failure) {
      if (!report) return;
      const row = report;
      try {
        s.tx(() => {
          if (!s.get(row.id)) return;
          if (!controller.signal.aborted && batch && !batch.valid())
            controller.abort("stale");
          if (controller.signal.aborted || failure || !commit)
            return interrupt(row);
          commit();
          const summary =
            (incomplete ? "已按现有记录整理 · " : "") + summarize(result);
          s.patch(row.id, {
            status: "completed",
            result,
            summary,
            ...(reflectError ? { error: reflectError } : {}),
          });
          if (
            !incomplete &&
            (result.skills.length ||
              result.memories.length ||
              result.rules.length)
          )
            s.inbox(conversation.id, row.title, summary, { ref: row.id });
        });
      } catch (error) {
        const current = s.get(row.id);
        if (current && ["running", "queued"].includes(current.status))
          s.tx(() => interrupt(row));
        console.error(error);
      } finally {
        maintenance.release(row);
      }
    },
  };
}

export async function learningTick(work: LearningHost, now: number) {
  const { s } = work;
  const pending = s
    .byStatus("learningState", "pending")
    .filter((row) => row.id !== LEARNING_GLOBAL_ID && row.conversationId);
  const chats = new Set<string>([
    mainConversationId,
    ...pending.map((row) => String(row.conversationId)),
  ]);
  const idle = idleSeconds(work, now);
  for (const id of chats) {
    if (id !== mainConversationId) await yieldToForeground();
    if (work.closed) return;
    const conversation = s.get(id);
    if (!conversation) continue;
    const state = s.get(learningStateId(id, conversation.projectId));
    const job = state?.status === "pending" && prepare(work, now, state, idle);
    const cycle: Cycle = job
      ? learning(work, job, now)
      : {
          controller: new AbortController(),
          facts: idleFacts(work, conversation, idle),
          actions: {},
        };
    if (!job && id !== mainConversationId) continue;
    await clockTick(work, now, cycle, id);
  }
}

export async function triggerReflection(
  work: LearningHost,
  conversationId: string,
  stage: Stage,
  now = Date.now(),
) {
  const { s } = work;
  const conversation = s.need(conversationId, "conversation");
  const state = s.get(learningStateId(conversationId, conversation.projectId));
  ensure(state, "当前对话暂无可总结的新记录");
  const job = prepare(work, now, state, idleSeconds(work, now));
  ensure(job, "当前对话暂不满足总结条件，请先确认学习模式已开启且无待审批操作", 409);
  const cycle = learning(work, job, now);
  const action = cycle.actions[stage];
  ensure(action, "未找到对应的学习阶段");
  let failure: unknown;
  try {
    await action(cycle.controller.signal);
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    cycle.finish?.(failure);
  }
  const latest = s.all("learningReport", conversationId, 1)[0];
  return latest?.summary || "已完成总结";
}
