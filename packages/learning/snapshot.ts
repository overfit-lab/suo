import type { Item } from "../contracts/index.ts";
import type { Stage } from "../contracts/learning.ts";
import type { LearningHost } from "./types.ts";
import { runtimeEvidence } from "../skills/evidence.ts";
import { digest } from "../storage/index.ts";
import { material } from "./review.ts";
import { experiences } from "./curation.ts";
import { eligible, type GlobalStateSlice, type Job } from "./schedule.ts";
import { visibleTurns } from "./state.ts";

function taskSummaries(work: LearningHost, taskIds: string[]) {
  return taskIds
    .map((id) => work.s.get(id))
    .filter((row): row is Item => row?.kind === "task")
    .map((task) => ({
      id: task.id,
      title: String(task.title ?? ""),
      goal: String(task.goal ?? "").slice(0, 300),
      status: String(task.status ?? ""),
      result: String(task.result ?? "").slice(0, 400),
    }));
}

export function snapshot(work: LearningHost, job: Job, report: Item) {
  const { s } = work;
  const { conversation, state } = job;
  const stage = report.stage as Stage;
  const isMemory = stage === "memory_consolidation";
  const isSkill = stage === "skill_extraction";
  const isTree = stage === "tree_evolution";

  const turns = visibleTurns(s, conversation, report.sources ?? []);
  const messages = new Set(
    turns.flatMap(({ input, answer }) => [input.id, answer.id]),
  );
  const fingerprint = digest(turns);
  const mode = s.prefs()["learning.mode"];
  const treeRevision = s.get("bot_tree")?.revision;
  const memories = job.memory ? work.memory.owner(conversation.id, false) : [];
  const stats = runtimeEvidence(s, conversation.id);

  let crossConversation:
    | Array<{
        conversationId: string;
        title: string;
        projectId?: string;
        turns: Array<{ request: string; response: string }>;
        tasks: ReturnType<typeof taskSummaries>;
        frictions: Array<{ kind: string; ref: string }>;
      }>
    | undefined;
  if (isTree && Array.isArray(report.consumedStates)) {
    crossConversation = [];
    for (const slice of report.consumedStates as GlobalStateSlice[]) {
      const chat = s.get(slice.conversationId);
      if (!chat) continue;
      const sliceTurns = visibleTurns(s, chat, slice.runs ?? []);
      crossConversation.push({
        conversationId: chat.id,
        title: String(chat.title ?? ""),
        projectId: chat.projectId ? String(chat.projectId) : undefined,
        turns: sliceTurns.slice(-8).map(({ input, answer }) => ({
          request: input.text.slice(0, 320),
          response: answer.text.slice(0, 320),
        })),
        tasks: taskSummaries(work, slice.globalTasks ?? []),
        frictions: (slice.frictions ?? []).map(({ kind, ref }) => ({
          kind,
          ref,
        })),
      });
    }
  }

  const tasks = isSkill ? taskSummaries(work, report.skillTasks ?? []) : [];
  const skillIssues: Array<{ skillId: string; reason: string }> = isSkill
    ? (report.skillIssues ?? []).map(
        ({ skillId, reason }: { skillId: string; reason: string }) => ({
          skillId,
          reason,
        }),
      )
    : [];

  const hasMaterial = isMemory
    ? turns.length >= 1
    : isSkill
      ? turns.length >= 1 || tasks.length > 0 || skillIssues.length > 0
      : turns.length >= 1 ||
        (crossConversation?.some(
          (slice) =>
            slice.turns.length > 0 ||
            slice.tasks.length > 0 ||
            slice.frictions.length > 0,
        ) ??
          false);

  const input =
    report.backend && hasMaterial
      ? material(work, conversation.id, stage, turns, memories, stats, {
          curated: isTree
            ? experiences(state, report.sources ?? []).curated
            : undefined,
          tasks,
          skillIssues,
          crossConversation,
        })
      : undefined;

  function valid(ref?: string) {
    const current = s.get(conversation.id);
    if (
      !current ||
      !eligible(
        work,
        current,
        state.project,
        Boolean(isMemory && report.preLoss),
      ) ||
      current.historyRevision !== conversation.historyRevision ||
      current.backend !== conversation.backend ||
      current.model !== conversation.model ||
      mode !== s.prefs()["learning.mode"] ||
      treeRevision !== s.get("bot_tree")?.revision
    )
      return false;
    if (ref && !messages.has(ref)) return true;
    if (fingerprint !== digest(visibleTurns(s, current, report.sources ?? [])))
      return false;
    if (!job.memory) return true;
    const cached = work.memory.files.entries;
    return memories.every((row) => cached.get(row.id)?.revision === row.revision);
  }
  return { input, memories, stats, turns, valid };
}
