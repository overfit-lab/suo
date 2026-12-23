import { addAbortListener } from "node:events";
import { setImmediate as yieldToForeground } from "node:timers/promises";
import { clockTick } from "../behavior/clock.ts";
import type { Cycle } from "../behavior/execute.ts";
import type { Item } from "../contracts/index.ts";
import { Budget } from "../core/budget.ts";
import type { Life } from "../core/life.ts";
import { ensure } from "../storage/index.ts";
import { claim, restoreBatch } from "./batches.ts";
import { distill } from "./compiler.ts";
import { consolidate } from "./consolidate.ts";
import {
  outcomes,
  parseReview,
  prepareReview,
  reviewPrompt,
  type Outcomes,
} from "./review.ts";
import { idleFacts, prepare, type Job, type Stage } from "./schedule.ts";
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

function learning(work: Life, job: Job): Cycle {
  const { s, maintenance } = work;
  const { conversation, state } = job;
  const controller = new AbortController();
  const result = outcomes();
  let report: Item | undefined;
  let commit: (() => void) | undefined;
  let includeDistill = false;
  let incomplete = false;
  let batch: ReturnType<typeof snapshot> | undefined;

  const review = (stage: Stage, active: AbortSignal) => {
    ensure(!report, "请选择一项学习任务");
    const dream = stage === "dreaming";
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
              instruction: reviewPrompt(dream),
              input: JSON.stringify(input),
            }),
          ]);
          proposals = parseReview(response);
        } catch (error) {
          if (!dream || signal.aborted) throw error;
          incomplete = true;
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
        if (!dream) return;
        consolidate(work, conversation.id, memories, result, stats);
        if (includeDistill) {
          const prior = visibleTurns(
            s,
            state,
            conversation,
            state.evidence ?? [],
          );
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
      quiet_review: (signal) => review("quiet_review", signal),
      dreaming: (signal) => review("dreaming", signal),
      distill: () => {
        ensure(report?.stage === "dreaming", "请先整理经验");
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
          s.patch(row.id, { status: "completed", result, summary });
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

export async function settledReview(work: Life, state: Item) {
  if (work.closed) return;
  const current = work.s.get(state.id);
  if (current?.revision !== state.revision) return;
  const now = Date.now();
  const job = prepare(work, now, current, true);
  if (!job?.facts.learning.pendingReview) return;
  await clockTick(work, now, learning(work, job), job.conversation.id);
}

export async function learningTick(work: Life, now: number) {
  const pending = work.s.byStatus("learningState", "pending");
  const main = pending.find(
    (row) =>
      row.conversationId === "main" &&
      row.project === work.s.get("main")?.projectId,
  );
  const job = main && prepare(work, now, main);
  await clockTick(
    work,
    now,
    job
      ? learning(work, job)
      : {
          controller: new AbortController(),
          facts: idleFacts(work, "main"),
          actions: {},
        },
  );
  for (const state of pending) {
    if (state.conversationId === "main") continue;
    await yieldToForeground();
    if (work.closed) return;
    const current = work.s.get(state.id);
    const next = current && prepare(work, now, current);
    if (next)
      await clockTick(work, now, learning(work, next), next.conversation.id);
  }
}
