import { assistantName } from "../contracts/profile.ts";
import { readProfile } from "../storage/profile.ts";
import { historyScope } from "./topics.ts";
import { actionsFor } from "./actions.ts";
import type { Store } from "../storage/index.ts";
import { historyFor } from "./recap.ts";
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
export function clock(s: Store) {
  return { now: new Date().toISOString(), timezone: s.prefs().timezone };
}
export function context(
  this: Chats,
  m: Message,
  fields?: string[],
  refs: string[] = [],
  window?: number,
) {
  const include = (field: string) => !fields || fields.includes(field);
  const chat = this.s.need(m.chat, "chat");
  const topic = m.meta.topic;
  const scope = historyScope(this.s, chat, m);
  const info = (row: Message) => {
    const reference = this.reference(row);
    return {
      id: row.id,
      role: row.role,
      source: row.source,
      created: row.created,
      topic:
        include("topic") && row.meta.topic && !row.meta.suppressed
          ? scope.byId.get(row.meta.topic)?.title
          : undefined,
      runId:
        row.role !== "user" && !row.meta.suppressed
          ? (row.meta.runId as string | undefined)
          : undefined,
      text: row.meta.suppressed ? "[已撤销]" : row.text,
      files: row.meta.suppressed
        ? undefined
        : (row.meta.files as string[] | undefined),
      reference: row.meta.suppressed ? undefined : reference,
    };
  };
  const prior = include("history")
    ? historyFor(this.s, m, scope, chat.compactThrough || 0, info, window)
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
    ...clock(this.s),
    identity: identity(
      this.s,
      !["worker", "automation", "delegate"].includes(m.source),
    ),
    source: m.source,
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
    history: prior?.history,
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
          .map(({ id, title, status, progress, question, artifacts }) => ({
            id,
            title,
            status,
            progress: progress && short(progress),
            question: status === "waiting_input" ? question : undefined,
            artifacts,
          })),
  };
}

export type TurnContext = Partial<
  Omit<ReturnType<typeof context>, "saveHistory">
> & {
  extra?: string[];
  instructions?: string;
  title?: string;
  checkpoint?: { completed: string; next?: string };
  workspace?: { title: string; directory?: string };
  skills?: { id: string; title: string; description: string }[];
};
export type HistoryRow = NonNullable<TurnContext["history"]>[number];
