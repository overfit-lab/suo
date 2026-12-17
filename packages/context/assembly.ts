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
  const info = (row: Message) => {
    const reference = this.reference(row);
    return {
      id: row.id,
      role: row.role,
      text: row.meta.suppressed
        ? "[已撤销]"
        : window
          ? row.text
          : short(row.text),
      files: row.meta.files,
      reference,
    };
  };
  const prior = include("history")
    ? historyFor(this.s, m, chat.compactThrough || 0, info, window)
    : undefined;
  const files = (m.meta.files || []).map((id: string) => {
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
    now: new Date().toISOString(),
    timezone: this.s.prefs().timezone,
    identity: {
      name: this.s.prefs().persona || "梭",
      owner: this.s.prefs().name,
      style: this.s.prefs().style,
      language: this.s.prefs().language,
    },
    topic: include("topic") ? (topic ? this.s.get(topic) : null) : undefined,
    topics: !include("topics")
      ? undefined
      : this.s
          .all("topic", chat.id, 6)
          .map((t) => ({ title: t.title, id: t.id })),
    snapshot: include("snapshot") ? chat.snapshot?.map(info) : undefined,
    compact: !include("compact")
      ? undefined
      : chat.compact
          ?.filter(
            (row: Message) => (row.meta.topic || null) === (topic || null),
          )
          .map(info),
    comparison: !include("comparison")
      ? undefined
      : m.meta.candidates?.map((id: string) => this.s.get(id)).filter(Boolean),
    commitments: !include("commitments")
      ? undefined
      : this.s
          .all("commitment", chat.id, 12)
          .filter((r) => r.status === "active"),
    ...(include("memory") ? this.memory.hot(chat.id, refs) : {}),
    history: prior?.history,
    earlier: prior?.earlier,
    saveHistory: prior?.save,
    quote: m.meta.replyTo ? info(this.s.msg(m.meta.replyTo)) : undefined,
    files,
    tasks: !include("tasks")
      ? undefined
      : this.s
          .all("task", chat.id, 25)
          .filter((task) => !task.topic || task.topic === topic)
          .slice(0, 8)
          .map((t) => ({ id: t.id, title: t.title, status: t.status })),
  };
}
