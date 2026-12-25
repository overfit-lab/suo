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
import {
  outcomes,
  parseReview,
  prepareReview,
  reviewPrompt,
  type Outcomes,
} from "./review.ts";
import {
  idleFacts,
  idleSeconds,
  prepare,
  type Job,
} from "./schedule.ts";
import { snapshot } from "./snapshot.ts";
import { visibleTurns } from "./state.ts";

function summarize(result: Outcomes) {
  const counts = [
    [result.skills.length, "项技能"],
    [result.memories.length, "条记忆待确认"],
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
    const evolution = stage === "tree_evolution";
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
              instruction: reviewPrompt(evolution),
              input: JSON.stringify(input),
            }),
          ]);
          proposals = parseReview(response, evolution);
        } catch (error) {
          if (!evolution || signal.aborted) throw error;
          incomplete = true;
          reflectError = err(error);
          console.error("[learning] tree_evolution reflect failed:", reflectError);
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
        if (!evolution)
          return consolidateMemories(work, conversation.id, memories, result);
        consolidate(work, conversation.id, result, stats);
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
  const pending = s.byStatus("learningState", "pending");
  const chats = new Set<string>([
    mainConversationId,
    ...pending.map((row) => row.conversationId),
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
