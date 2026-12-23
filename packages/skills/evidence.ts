import type { Item } from "../contracts/index.ts";
import type { Store } from "../storage/index.ts";

const historyLength = 10;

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

export function runtimeEvidence(s: Store, conversationId: string) {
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
      const successes = rows.filter((row) => successfulCall(skill, row)).length;
      return { uses: rows.length, successes };
    },
  };
}
export type Evidence = ReturnType<typeof runtimeEvidence>;

export function recentEvidence<T extends { passed: boolean }>(
  prior: T[],
  outcome: T,
) {
  const history = [...prior, outcome].slice(-historyLength);
  const ratio = history.filter((row) => row.passed).length / history.length;
  return { history, ratio, demote: history.length >= 3 && ratio < 0.25 };
}
