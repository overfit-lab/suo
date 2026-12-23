import type { Item } from "../contracts/index.ts";
import { skillEvidencePolicy } from "../contracts/skills.ts";
import { digest, uid, type Store } from "../storage/index.ts";
import { skillReadiness, type SkillStatus } from "./definition.ts";

const { historyLength, minimumSamples, promoteRatio, demoteRatio } =
  skillEvidencePolicy;

export function successfulCall(skill: Item, row: Item) {
  return (
    !row.trial &&
    row.skill === skill.id &&
    row.version === skill.activeVersion &&
    row.hash === skill.hash &&
    row.status === "completed" &&
    (!skill.check || row.checked === true)
  );
}

export type SkillEvidenceSummary = {
  samples: number;
  successes: number;
  ratio: number;
};

export function summarizeEvidence(
  outcomes: readonly { passed: boolean }[],
): SkillEvidenceSummary {
  const samples = outcomes.length;
  const successes = outcomes.filter((row) => row.passed).length;
  return {
    samples,
    successes,
    ratio: samples ? successes / samples : 0,
  };
}

export type SkillStatusDecision = "promote" | "demote" | "hold";

export function statusDecision(
  status: SkillStatus,
  summary: SkillEvidenceSummary,
): SkillStatusDecision {
  if (status !== "provisional" || summary.samples < minimumSamples)
    return "hold";
  if (summary.ratio < demoteRatio) return "demote";
  if (summary.ratio >= promoteRatio) return "promote";
  return "hold";
}

export function nextSkillStatus(
  status: SkillStatus,
  outcomes: readonly { passed: boolean }[],
): SkillStatus {
  const decision = statusDecision(status, summarizeEvidence(outcomes));
  return decision === "promote"
    ? "effective"
    : decision === "demote"
      ? "proposed"
      : status;
}

export type SkillRuntimeEvidence = {
  byRun: Map<string, Item[]>;
  summarize(skill: Item): {
    uses: number;
    successes: number;
    ratio: number;
  };
};

export function runtimeEvidence(
  s: Store,
  conversationId: string,
): SkillRuntimeEvidence {
  const calls = s
    .all("skillRun", conversationId, 500)
    .filter((row) => !row.trial);
  const bySkill = Map.groupBy(calls, (row) => row.skill);
  return {
    byRun: Map.groupBy(
      calls.filter((r) => r.runId),
      (row) => row.runId,
    ),
    summarize(skill: Item) {
      const rows = (bySkill.get(skill.id) ?? [])
        .filter(
          (row) =>
            row.hash === skill.hash &&
            row.version === skill.activeVersion,
        )
        .slice(0, historyLength);
      const summary = summarizeEvidence(
        rows.map((row) => ({ passed: successfulCall(skill, row) })),
      );
      return {
        uses: summary.samples,
        successes: summary.successes,
        ratio: summary.ratio,
      };
    },
  };
}
export type Evidence = SkillRuntimeEvidence;

export function promotionEligible(
  skill: Item,
  outcomes: { uses?: number; successes?: number },
) {
  const ready = skillReadiness(skill);
  if (!ready.enabled || ready.status !== "provisional") return false;
  const samples = outcomes.uses ?? 0;
  const successes = outcomes.successes ?? 0;
  return (
    statusDecision("provisional", {
      samples,
      successes,
      ratio: samples ? successes / samples : 0,
    }) === "promote"
  );
}

export function recentEvidence<T extends { passed: boolean }>(
  prior: T[],
  outcome: T,
) {
  const history = [...prior, outcome].slice(-historyLength);
  const summary = summarizeEvidence(history);
  return {
    history,
    ratio: summary.ratio,
    demote: statusDecision("provisional", summary) === "demote",
  };
}

export type SkillAttemptStatus =
  | "running"
  | "completed"
  | "needs_review"
  | "failed"
  | "timeout"
  | "aborted"
  | "check_failed";

export type SkillAttemptInput = {
  conversationId: string;
  skill: string;
  version: number;
  hash: string;
  status: SkillAttemptStatus;
  entry?: "program" | "test" | "check";
  runId?: string;
  receipt?: string;
  trial?: boolean;
  counted?: boolean;
  inputDigest?: string;
  resultDigest?: string;
  result?: unknown;
  checked?: boolean;
  error?: string;
};

/** Record an attempt, including start and every failure mode, in the skill ledger. */
export function recordSkillAttempt(s: Store, attempt: SkillAttemptInput) {
  const receipt = attempt.receipt ?? uid("skillRun");
  const trial = !!attempt.trial;
  s.put(
    "skillRun",
    {
      conversationId: attempt.conversationId,
      skill: attempt.skill,
      version: attempt.version,
      ...(attempt.runId ? { runId: attempt.runId } : {}),
      hash: attempt.hash,
      ...(attempt.entry ? { entry: attempt.entry } : {}),
      inputDigest: attempt.inputDigest ?? "",
      resultDigest:
        attempt.resultDigest ??
        (attempt.result !== undefined ? digest(attempt.result) : undefined),
      status: attempt.status,
      ...(attempt.checked !== undefined ? { checked: attempt.checked } : {}),
      counted: attempt.counted ?? !trial,
      trial,
      ...(attempt.error !== undefined ? { error: attempt.error } : {}),
    },
    receipt,
  );
  return receipt;
}
