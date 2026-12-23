import type { Cycle } from "../behavior/execute.ts";
import type { Item } from "../contracts/index.ts";
import { runtimeEvidence } from "../skills/evidence.ts";
import type { Life } from "../core/life.ts";
import {
  learningFacts,
  selectLearningJob,
  type Job,
  type Stage,
} from "./schedule.ts";
import { Budget } from "../core/budget.ts";
import { digest, uid, ensure } from "../storage/index.ts";
import { visibleTurns, writable } from "./state.ts";
import {
  applyReview,
  material,
  outcomes,
  parseReview,
  reviewPrompt,
  type Outcomes,
} from "./review.ts";
import { consolidate } from "./consolidate.ts";
import { distill } from "./compiler.ts";

const stageTitles = {
  quiet_review: "静默复盘",
  dreaming: "经验整理",
} satisfies Record<Stage, string>;

function summarize(result: Outcomes) {
  const counts = [
    [result.skills.length, "skills"],
    [result.memories.length, "memories to confirm"],
    [result.rules.length, "rules"],
    [result.archived.length, "archived memories"],
    [result.disabled.length, "paused rules"],
    [result.promoted.length, "verified skills"],
    [result.merged.length, "merged skills"],
    [result.duplicates.length, "duplicates"],
    [result.rejected, "rejected suggestions"],
  ];
  return (
    counts
      .filter(([count]) => count)
      .map(([count, label]) => `${count} ${label}`)
      .join(" · ") || "Nothing new"
  );
}

function learning(work: Life, job: Job): Cycle {
  const { s } = work;
  const { state, conversation, turns, limits } = job;
  const ctrl = new AbortController();
  const id = uid("learningReport");
  let report: Item | undefined;
  let dream = false;
  let incomplete = false;
  let evidence: string[] = [];
  let stats: ReturnType<typeof runtimeEvidence>;
  const result = outcomes();
  const cancel = ({
    type,
    ref,
    conversationId: target,
  }: {
    type: string;
    ref: string;
    conversationId: string;
  }) => {
    if (
      ["preferences", "bot_tree", conversation.id, state?.id].includes(ref) ||
      type === "provider.updated" ||
      type.startsWith("memory.") ||
      type.startsWith("rule.") ||
      type.startsWith("skill.") ||
      (target === conversation.id && type.startsWith("message."))
    )
      ctrl.abort();
  };
  const review = async (stage: Stage, active: AbortSignal) => {
    ensure(
      state && job.facts.learning.allowed && writable(s, conversation),
      "Check learning permissions",
    );
    ensure(!report, "Select a learning task");
    dream = stage === "dreaming";
    const { backend, model } = job.select(stage);
    ensure(dream || backend, "Select an available review assistant");
    report = s.put(
      "learningReport",
      {
        conversationId: conversation.id,
        title: stageTitles[stage],
        stage,
        status: "running",
        messageId: turns.at(-1)?.input.id,
        sources: turns.map((turn) => turn.run.id),
        backend,
      },
      id,
    );
    const signal = AbortSignal.any([active, AbortSignal.timeout(120000)]);
    s.events.on("event", cancel);
    const readMemory = () =>
      job.memory ? work.memory.owner(conversation.id, false) : [];
    const memories = readMemory();
    stats = runtimeEvidence(s, conversation.id);
    const input =
      backend && (!dream || turns.length >= 2 || memories.length >= 2)
        ? material(work, conversation.id, turns, memories, dream, stats)
        : undefined;
    let proposals: ReturnType<typeof parseReview> | undefined;
    if (input) {
      try {
        const response = await work.runtime.reflect({
          backend,
          signal,
          runId: id,
          budget: new Budget(s, id, conversation.id, "autonomous"),
          selection: { model, permission: "plan" },
          instruction: reviewPrompt(dream),
          input: JSON.stringify(input),
        });
        proposals = parseReview(response);
      } catch (error) {
        if (!dream || signal.aborted) throw error;
      }
    }
    signal.throwIfAborted();
    const current = s.need(conversation.id, "conversation");
    if (
      work.closed ||
      !writable(s, current) ||
      current.projectId !== state.project ||
      s.get(state.id)?.revision !== state.revision ||
      (job.history &&
        digest(visibleTurns(s, state, current)) !== digest(turns)) ||
      digest(readMemory()) !== digest(memories)
    ) {
      ctrl.abort();
      signal.throwIfAborted();
    }
    s.events.off("event", cancel);
    if (input && proposals)
      await applyReview(
        work,
        report,
        input,
        memories,
        proposals,
        result,
        job.memory,
      );
    incomplete = !!input && !proposals;
    if (dream)
      consolidate(work, conversation.id, memories, result, stats);
  };
  return {
    controller: ctrl,
    facts: job.facts,
    actions: {
      quiet_review: (signal) => review("quiet_review", signal),
      dreaming: (signal) => review("dreaming", signal),
      distill: () => {
        ensure(
          state && dream && report && job.history,
          "Consolidate experience first",
        );
        const prior = visibleTurns(s, state, conversation, state.evidence ?? []);
        evidence = distill(
          work,
          report,
          [...prior, ...turns],
          limits.matches,
          result,
          stats,
        );
      },
    },
    finish(failure) {
      s.events.off("event", cancel);
      if (!report || !state || !s.get(id)) return;
      if (failure || ctrl.signal.aborted) {
        const cancelled = ctrl.signal.aborted;
        s.patch(id, {
          status: cancelled ? "cancelled" : "failed",
          result,
          summary: cancelled ? "Aborted" : "Learning did not complete",
        });
        if (!cancelled && s.get(state.id)?.revision === state.revision) {
          const attempts = state.attempts + 1;
          if (!dream && attempts >= 2)
            s.patch(state.id, {
              reviewPending: false,
              attempts: 0,
              at: 0,
            });
          else
            s.patch(state.id, {
              attempts,
              at: Date.now() + 60000,
              status: attempts < 2 ? "pending" : "waiting",
            });
        }
        return;
      }
      const title = report.title;
      s.tx(() => {
        if (dream)
          s.patch(state.id, {
            status: "waiting",
            evidence,
            runs: [],
            changes: [],
            reviewPending: false,
          });
        else
          s.patch(state.id, {
            reviewPending: false,
            attempts: 0,
            at: 0,
          });
        const summary =
          (incomplete ? "Assistant consolidation incomplete · " : "") +
          summarize(result);
        s.patch(id, { status: "completed", result, summary });
        if (
          result.skills.length ||
          result.memories.length ||
          result.rules.length
        )
          s.inbox(conversation.id, title, summary, { ref: id });
      });
    },
  };
}

export function learningCycle(work: Life, now: number): Cycle {
  const job = selectLearningJob(work, now);
  if (job) return learning(work, job);
  return {
    controller: new AbortController(),
    facts: learningFacts(work, now, undefined),
    actions: {},
  };
}
