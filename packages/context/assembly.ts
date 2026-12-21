import { executionChat } from "../context/projectScope.ts";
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
import type { Chats } from "./index.ts";
import type { Message } from "../contracts/index.ts";
export const short = (text: string) => text.slice(0, 900);
export function reference(this: Chats, row: Message) {
  if (!row.meta.reference) return;
  try {
    const source = this.s.msg(row.meta.reference);
    if (
      source.chat === row.meta.from &&
      !source.meta.suppressed &&
      this.s.get(source.chat)
    )
      return { chat: source.chat, id: source.id, text: short(source.text) };
  } catch {}
  return null;
}

function identity(
  s: Store,
  personal: boolean,
): {
  name: string;
  owner: string;
  style: string;
  language: string;
  soul?: string;
  user?: string;
} {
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
  this: Chats,
  m: Message,
  fields?: string[],
  refs: string[] = [],
  window?: number,
) {
  const include = (field: string) => !fields || fields.includes(field);
  const now = Date.now();
  const timezone = resolveTimezone(this.s.prefs().timezone);
  const chat = executionChat(this.s, m.chat);
  const info = (row: Message) => {
    const reference = this.reference(row);
    return {
      ...messageForAgent(row),
      reference: row.meta.suppressed ? undefined : reference,
    };
  };
  const historyRow = (row: Message) => ({
    ...info(row),
    runId:
      row.role !== "user" && !row.meta.suppressed
        ? (row.meta.runId as string | undefined)
        : undefined,
  });
  const prior = historyFor(
    this.s,
    m,
    chat.compactThrough || 0,
    historyRow,
    window,
  );
  const files = ((m.meta.files || []) as string[]).map((id: string) => {
    const file = this.s.need(id, "file");
    return {
      id,
      title: file.title,
      text:
        file.size <= 2e6 &&
        /\.(md|csv|txt|json|ts|js|html|log)$/i.test(file.title)
          ? this.readFile(id, chat.id).slice(0, 7000)
          : undefined,
    };
  });
  return {
    chat: chat.id,
    ...clock(this.s, now),
    identity: identity(this.s, include("profile")),
    source: m.source,
    reports: m.meta.taskReport
      ? reportsFor(this.s, m.chat, m.meta.taskReport)
      : undefined,
    actions: prior ? actionsFor(this.s, chat.id, prior.history) : undefined,
    snapshot: (chat.snapshot as Message[] | undefined)?.map(info),
    compact: (chat.compact as Message[] | undefined)?.map(info),
    commitments: !include("commitments")
      ? undefined
      : this.s
          .byStatus("commitment", "active", chat.id)
          .slice(-12)
          .map(({ id, title, next }) => ({ id, title, next })),
    schedules: !include("schedules")
      ? undefined
      : this.s
          .all("schedule", chat.id, 20)
          .filter((row) => row.status === "active" && row.at >= now - 3600000)
          .sort((a, b) => a.at - b.at)
          .slice(0, 8)
          .map((row) => ({
            id: row.id,
            title: row.title,
            at: formatTime(row.at, timezone),
            note: row.note || undefined,
          })),
    intentions: !include("intentions")
      ? undefined
      : [
          ...this.s.byStatus("intention", "due", chat.id),
          ...this.s.byStatus("intention", "active", chat.id),
        ]
          .slice(0, 8)
          .map(({ id, title, at, on }) => ({
            id,
            title,
            at: at ? formatTime(at, timezone) : undefined,
            on,
          })),
    ...(include("memory") || refs.length
      ? this.memory.hot(chat.id, refs)
      : {}),
    history: prior?.history.map(({ runId, ...message }) => message),
    timeline: prior?.timeline,
    earlier: prior?.earlier,
    omitted: prior?.omitted,
    saveHistory: prior?.save,
    quote: m.meta.replyTo ? info(this.s.msg(m.meta.replyTo)) : undefined,
    files,
    tasks: !include("tasks")
      ? undefined
      : this.s
          .all("task", chat.id, 25)
          .slice(0, 8)
          .map((task) => {
            const { id, title, status, progress, question, artifacts } = task;
            const run = task.runId ? this.s.get(task.runId) : undefined;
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
    title: string;
    directory: string;
    quotaMB?: number;
    projectId?: string;
    ssh?: boolean;
    guide?: string;
    skills?: string;
  };
  skills?: { id: string; title: string; description: string }[];
};
export type HistoryRow = NonNullable<TurnContext["history"]>[number];
