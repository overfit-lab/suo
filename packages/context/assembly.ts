import { executionChat } from "./projectScope.ts";
import { assistantName } from "../contracts/profile.ts";
import { reportsFor } from "../tasks/reports.ts";
import { readProfile } from "../storage/profile.ts";
import { historyScope } from "./topics.ts";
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
  const topic = m.meta.topic;
  const scope = historyScope(this.s, chat, m);
  const info = (row: Message) => {
    const reference = this.reference(row);
    return {
      ...messageForAgent(row),
      topic:
        include("topic") && row.meta.topic && !row.meta.suppressed
          ? scope.byId.get(row.meta.topic)?.title
          : undefined,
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
  const prior = include("history")
    ? historyFor(this.s, m, scope, chat.compactThrough || 0, historyRow, window)
    : undefined;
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
    identity: identity(
      this.s,
      !["worker", "automation", "delegate"].includes(m.source),
    ),
    source: m.source,
    reports: m.meta.taskReport
      ? reportsFor(this.s, m.chat, m.meta.taskReport)
      : undefined,
    actions: prior ? actionsFor(this.s, chat.id, prior.history) : undefined,
    topic: include("topic")
      ? topic
        ? scope.byId.get(topic)
        : null
      : undefined,
    topics: !include("topics")
      ? undefined
      : scope.topics.slice(0, 6).map((t) => ({ title: t.title, id: t.id })),
    snapshot: include("snapshot")
      ? (chat.snapshot as Message[] | undefined)?.map(info)
      : undefined,
    compact: !include("compact")
      ? undefined
      : (chat.compact as Message[] | undefined)
          ?.filter((row) => scope.includes(row.meta.topic))
          .map(info),
    comparison: !include("comparison")
      ? undefined
      : m.meta.candidates?.map((id: string) => this.s.get(id)).filter(Boolean),
    commitments: !include("commitments")
      ? undefined
      : this.s
          .byStatus("commitment", "active", chat.id)
          .slice(-12)
          .map(({ id, title, next }) => ({ id, title, next })),
    ...(include("memory") ? this.memory.hot(chat.id, refs) : {}),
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
          .filter((task) => scope.includes(task.topic))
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
  title?: string;
  checkpoint?: AgentCheckpoint;
  userInstructions?: string;
  workspace?: {
    title: string;
    directory: string;
    quotaMB?: number;
    projectId?: string;
    ssh?: boolean;
    guide?: string;
  };
  skills?: { id: string; title: string; description: string }[];
};
export type HistoryRow = NonNullable<TurnContext["history"]>[number];
