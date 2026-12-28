import { assistantName } from "../contracts/profile.ts";
import { formatPresetsPrompt, parseAgentPresets } from "../contracts/presets.ts";
import type { TaskReport, TaskReportEntry } from "../contracts/tasks.ts";
import { readProfile } from "../storage/profile.ts";
import { actionsFor } from "./actions.ts";
import type { Store } from "../storage/index.ts";
import { timelineRows, timelineEnd, timelineVersion } from "./timeline.ts";
import {
  messageForAgent,
  taskTimes,
  type AgentCheckpoint,
} from "./agentView.ts";
import { formatTime, resolveTimezone } from "./time.ts";
import { contextLimits } from "./limits.ts";
import type { Item, Message } from "../contracts/index.ts";

export const short = (text: string) => text.slice(0, contextLimits.shortText);

function reportRow(entry: TaskReportEntry) {
  return {
    id: entry.id,
    title: entry.title ?? "",
    status: entry.status,
    progress: entry.progress || undefined,
    next: entry.next || undefined,
    question: entry.question ?? undefined,
    result: entry.result?.slice(0, 8000) ?? "",
    error: entry.error ?? undefined,
    artifacts: entry.artifacts,
  };
}

export function reportsFor(
  store: Store,
  conversationId: string,
  report: TaskReport,
) {
  return report.flatMap((entry) => {
    if (entry.title !== undefined) {
      const task = store.get(entry.id);
      if ((entry.conversationId ?? task?.conversationId) !== conversationId)
        return [];
      return [reportRow(entry)];
    }
    const task = store.get(entry.id);
    if (
      task?.kind !== "task" ||
      task.conversationId !== conversationId ||
      task.attempt !== entry.attempt ||
      task.status !== entry.status ||
      task.reportedAttempt === entry.attempt
    )
      return [];
    return [
      reportRow({
        id: task.id,
        attempt: task.attempt ?? 0,
        status: task.status,
        conversationId: task.conversationId,
        title: task.title,
        ...(task.progress ? { progress: task.progress } : {}),
        ...(task.checkpoint?.next ? { next: task.checkpoint.next } : {}),
        question: task.question ?? null,
        result: task.result?.slice(0, 8000) ?? null,
        error: task.error ?? null,
        artifacts: task.artifacts ?? [],
      }),
    ];
  });
}

export function reference(this: { s: Store }, row: Message) {
  if (!row.meta.reference) return;
  try {
    const source = this.s.msg(String(row.meta.reference));
    if (
      source.conversationId === row.meta.from &&
      !source.meta.suppressed &&
      this.s.get(source.conversationId)
    )
      return {
        conversationId: source.conversationId,
        id: source.id,
        text: short(source.text),
      };
  } catch {
    // Referenced message may have been removed.
  }
  return null;
}

function identity(s: Store, personal: boolean): {
  name: string;
  owner: string;
  tone?: "natural" | "concise";
  style: string;
  language: string;
  soul: string;
  user: string | undefined;
} {
  const { persona, name, style, language, tone } = s.prefs();
  return {
    name: persona || assistantName,
    owner: name,
    tone: tone === "concise" ? "concise" : "natural",
    style,
    language,
    soul: readProfile(s, "soul").text,
    user: personal ? readProfile(s, "user").text : undefined,
  };
}

export function clock(s: Store, now = Date.now()) {
  const timezone = resolveTimezone(s.prefs().timezone);
  return { now: formatTime(now, timezone), timezone };
}

import type { forkContext } from "./fork.ts";
import { resolveArtifactPath } from "../conversations/files.ts";
import type { Memory } from "../memory/index.ts";

export interface ContextConversationHost {
  s: Store;
  memory: Pick<Memory, "hot">;
  seed(conversationId: string): ReturnType<typeof forkContext>;
  reference(row: Message): { conversationId: string; id: string; text: string } | null | undefined;
  readFile(id: string, conversationId: string): string;
}

export function context(
  this: ContextConversationHost,
  message: Message,
  fields?: string[],
  refs: string[] = [],
) {
  const now = Date.now();
  const timezone = resolveTimezone(this.s.prefs().timezone);
  const conversation = this.s.need(message.conversationId, "conversation");
  const isolated = !!conversation.isolatedContext;
  const include = (field: string) =>
    (!fields || fields.includes(field)) &&
    (!isolated ||
      !["profile", "memory", "commitments", "schedules", "intentions"].includes(
        field,
      ));
  const workspaceRow = conversation.workspaceId
    ? this.s.get(String(conversation.workspaceId))
    : undefined;
  const workspace =
    workspaceRow?.kind === "workspace" && workspaceRow.status === "active"
      ? workspaceRow
      : undefined;
  const seed = this.seed(conversation.id);
  const info = (row: Message) => {
    const ref = this.reference(row);
    return {
      ...messageForAgent(row),
      reference: row.meta.suppressed ? undefined : ref,
    };
  };
  const historyRow = (row: Message) => ({
    ...info(row),
    runId:
      row.role !== "user" &&
      !row.meta.suppressed &&
      typeof row.meta.runId === "string"
        ? row.meta.runId
        : undefined,
  });
  const through = timelineEnd(this.s, conversation.id);
  const prior = timelineRows(
    this.s,
    message,
    through,
    conversation.contextAfter,
  );
  const history = prior.rows.map(historyRow);
  const attachments = Array.isArray(message.meta.files)
    ? message.meta.files.filter(
        (id: unknown): id is string => typeof id === "string",
      )
    : [];
  const files = attachments.map((id) => {
    const file = this.s.need(id, "file");
    return {
      id,
      title: file.title,
      path: resolveArtifactPath(this.s.home, file),
      text:
        file.size <= contextLimits.attachmentPreviewBytes &&
        /\.(md|csv|txt|json|ya?ml|toml|ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|c|cpp|h|hpp|sh|sql|xml|html|css|log)$/i.test(
          file.title,
        )
          ? this.readFile(id, conversation.id).slice(
              0,
              contextLimits.attachmentPreviewChars,
            )
          : undefined,
    };
  });
  return {
    conversationId: conversation.id,
    projectId: workspace?.projectId,
    workspaceId: workspace?.id,
    ...clock(this.s, now),
    identity: identity(this.s, include("profile")),
    presets: formatPresetsPrompt(parseAgentPresets(this.s.prefs()["agent.presets"])),
    source: message.source,
    reports: message.meta.taskReport
      ? reportsFor(this.s, conversation.id, message.meta.taskReport)
      : undefined,
    actions: actionsFor(this.s, conversation.id, history),
    seed: seed?.text,
    commitments: !include("commitments")
      ? undefined
      : this.s
          .byStatus("commitment", "active", conversation.id)
          .slice(-contextLimits.commitments)
          .map(({ id, title, next }) => ({ id, title, next })),
    schedules: !include("schedules")
      ? undefined
      : this.s
          .byStatus("schedule", "active", conversation.id)
          .filter((row) => row.at >= now - contextLimits.scheduleGraceMs)
          .sort((left, right) => left.at - right.at)
          .slice(0, contextLimits.schedules)
          .map((row) => ({
            id: row.id,
            title: row.title,
            at: formatTime(row.at, timezone),
            note: row.note || undefined,
          })),
    intentions: !include("intentions")
      ? undefined
      : [
          ...this.s.byStatus("intention", "due", conversation.id),
          ...this.s.byStatus("intention", "active", conversation.id),
        ]
          .slice(0, contextLimits.intentions)
          .map(({ id, title, at, on }) => ({
            id,
            title,
            at: at ? formatTime(at, timezone) : undefined,
            on,
          })),
    ...(include("memory") || refs.length
      ? this.memory.hot(conversation.id, refs)
      : {}),
    history,
    timeline: {
      through,
      revision: timelineVersion(this.s, conversation.id),
      positions: prior.positions,
    },
    omitted: prior.omitted,
    quote: message.meta.replyTo
      ? info(this.s.msg(String(message.meta.replyTo)))
      : undefined,
    files,
    tasks: !include("tasks")
      ? undefined
      : this.s
          .all("task", conversation.id, contextLimits.taskScan)
          .slice(0, contextLimits.tasks)
          .map((task) => {
            const { id, title, status, progress, question, artifacts } = task;
            const run = task.runId ? this.s.get(String(task.runId)) : undefined;
            const started = run?.created ?? task.created;
            return {
              id,
              title,
              status,
              progress: progress && short(progress),
              question: status === "waiting_input" ? question : undefined,
              artifacts,
              ...taskTimes(task, timezone, now, started),
            };
          }),
  };
}

export type TurnContext = Partial<
  Omit<ReturnType<typeof context>, "timeline">
> & {
  handoff?: string;
  previousGoal?: string;
  previousResult?: string;
  extra?: string[];
  instructions?: string;
  userInstructions?: string;
  title?: string;
  checkpoint?: AgentCheckpoint;
  workspace?: {
    id?: string;
    kind?: string;
    title: string;
    directory: string;
    quotaMB?: number;
    projectId?: string;
    ssh?: boolean;
    guide?: string;
    skills?: string;
  };
  skills?: {
    id: string;
    title: string;
    description: string;
    hash?: string;
  }[];
  /** Suppresses workspace metadata rendering when only workspace guide/skills changed. */
  omitWorkspaceMeta?: boolean;
  /** Per-section diff or cleared notices produced by session delta planning. */
  sectionNotice?: Partial<Record<import("./sessionDelta.ts").TrackedSectionId, string>>;
  /** Marks tracked sections whose full value replaces an earlier delivered copy. */
  replaced?: Partial<Record<import("./sessionDelta.ts").TrackedSectionId, true>>;
};
export type HistoryRow = NonNullable<TurnContext["history"]>[number];
export type { Item };
export {
  contextBudget,
  contextSections,
  renderContext,
  type ContextSection,
} from "./sections.ts";
