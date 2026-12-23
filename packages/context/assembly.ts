import { assistantName } from "../contracts/profile.ts";
import { reportsFor } from "../tasks/reports.ts";
import { readProfile } from "../storage/profile.ts";
import { actionsFor } from "./actions.ts";
import type { Store } from "../storage/index.ts";
import { historyFor } from "./recap.ts";
import {
  messageForAgent,
  taskTimes,
  type AgentCheckpoint,
} from "./agentView.ts";
import { formatTime, resolveTimezone } from "./time.ts";
import { contextLimits } from "./limits.ts";
import type { Conversations } from "../conversations/index.ts";
import type { Item, Message } from "../contracts/index.ts";

export const short = (text: string) =>
  text.slice(0, contextLimits.shortText);

export function reference(this: Conversations, row: Message) {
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

function identity(s: Store, personal: boolean) {
  const { persona, name, style, language } = s.prefs();
  return {
    name: persona || assistantName,
    owner: name,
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

export function context(
  this: Conversations,
  message: Message,
  fields?: string[],
  refs: string[] = [],
  window?: number,
) {
  const include = (field: string) => !fields || fields.includes(field);
  const now = Date.now();
  const timezone = resolveTimezone(this.s.prefs().timezone);
  const conversation = this.s.need(message.conversationId, "conversation");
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
  const prior = historyFor(
    this.s,
    message,
    conversation.compactThrough || 0,
    historyRow,
    window,
  );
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
      text:
        file.size <= contextLimits.attachmentPreviewBytes &&
        /\.(md|csv|txt|json|ts|js|html|log)$/i.test(file.title)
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
    source: message.source,
    reports: message.meta.taskReport
      ? reportsFor(this.s, conversation.id, message.meta.taskReport)
      : undefined,
    actions: prior
      ? actionsFor(this.s, conversation.id, prior.history)
      : undefined,
    seed: seed?.summary,
    compact: Array.isArray(conversation.compact)
      ? conversation.compact
          .filter(
            (row: unknown): row is Message =>
              !!row &&
              typeof row === "object" &&
              "id" in row &&
              typeof row.id === "string",
          )
          .map(info)
      : undefined,
    commitments: !include("commitments")
      ? undefined
      : this.s
          .byStatus("commitment", "active", conversation.id)
          .slice(-contextLimits.commitments)
          .map(({ id, title, next }) => ({ id, title, next })),
    schedules: !include("schedules")
      ? undefined
      : this.s
          .all("schedule", conversation.id, contextLimits.scheduleScan)
          .filter(
            (row) =>
              row.status === "active" &&
              row.at >= now - contextLimits.scheduleGraceMs,
          )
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
    history: prior?.history.map(({ runId, ...row }) => row),
    timeline: prior?.timeline,
    earlier: prior?.earlier,
    omitted: prior?.omitted,
    saveHistory: prior?.save,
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
  Omit<ReturnType<typeof context>, "saveHistory" | "timeline">
> & {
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
};
export type HistoryRow = NonNullable<TurnContext["history"]>[number];
export type { Item };
export {
  contextBudget,
  contextSections,
  renderContext,
  type ContextSection,
} from "./sections.ts";
