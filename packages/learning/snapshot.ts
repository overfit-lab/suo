import type { Item } from "../contracts/index.ts";
import type { Life } from "../core/life.ts";
import { runtimeEvidence } from "../skills/evidence.ts";
import { digest } from "../storage/index.ts";
import { material } from "./review.ts";
import { experiences } from "./curation.ts";
import { eligible, type Job } from "./schedule.ts";
import { visibleTurns } from "./state.ts";

export function snapshot(work: Life, job: Job, report: Item) {
  const { s } = work;
  const { conversation, state } = job;
  const evolution = report.stage === "tree_evolution";
  const turns = visibleTurns(s, conversation, report.sources);
  const messages = new Set(
    turns.flatMap(({ input, answer }) => [input.id, answer.id]),
  );
  const fingerprint = digest(turns);
  const mode = s.prefs()["learning.mode"];
  const treeRevision = s.get("bot_tree")?.revision;
  const readMemory = () =>
    job.memory ? work.memory.owner(conversation.id, false) : [];
  const memories = readMemory();
  const stats = runtimeEvidence(s, conversation.id);
  const input =
    report.backend && turns.length >= (evolution ? 2 : 1)
      ? material(
          work,
          conversation.id,
          turns,
          memories,
          stats,
          evolution ? experiences(state, report.sources).curated : undefined,
        )
      : undefined;

  function valid(ref?: string) {
    const current = s.get(conversation.id);
    if (
      !current ||
      !eligible(work, current, state.project) ||
      current.historyRevision !== conversation.historyRevision ||
      current.backend !== conversation.backend ||
      current.model !== conversation.model ||
      mode !== s.prefs()["learning.mode"] ||
      treeRevision !== s.get("bot_tree")?.revision
    )
      return false;
    if (ref && !messages.has(ref)) return true;
    if (fingerprint !== digest(visibleTurns(s, current, report.sources)))
      return false;
    const revisions = new Map(
      readMemory().map((row) => [row.id, row.revision]),
    );
    return memories.every((row) => revisions.get(row.id) === row.revision);
  }
  return { input, memories, stats, turns, valid };
}
