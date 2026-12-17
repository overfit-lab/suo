import {
  contentText,
  getCurrentSystemMessage,
  type Message,
  type UserMessage,
} from "@earendil-works/pi-ai";
import { estimateMessageTokens } from "@earendil-works/pi-ai/utils/estimate";
import { textTokens } from "../context/tokens.ts";
import { excerpt } from "./summary.ts";

export function prompt(
  context: string,
  input: string,
  summary?: string,
): UserMessage {
  const notes = summary ? `\n\n早前记录摘要（仅供参考）\n${summary}` : "";
  return {
    role: "user",
    content: context + notes + "\n\n当前请求\n" + input,
    timestamp: Date.now(),
  };
}

// Keep the task and the references needed to look up source material verbatim.
// History and inline attachment previews can be condensed independently.
export function splitContext(raw: string, keep: number) {
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    data = null;
  }
  if (!data || typeof data !== "object" || Array.isArray(data))
    return { base: "{}", records: raw };
  const { history, earlier, ...base } = data;
  const records: Record<string, unknown> = {};
  let prefix;
  if (Array.isArray(history)) {
    let start = history.length;
    while (start > 0) {
      const tokens = textTokens(JSON.stringify(history[start - 1]));
      if (tokens > keep) break;
      keep -= tokens;
      start--;
    }
    base.history = history.slice(start);
    if (start)
      prefix = {
        last: history[start - 1].id,
        source: JSON.stringify({ earlier, history: history.slice(0, start) }),
      };
  }
  if (!prefix) base.earlier = earlier;
  if (Array.isArray(base.files)) {
    const previews = base.files.filter((file: { text?: string }) => file?.text);
    if (previews.length) {
      records.files = previews;
      base.files = base.files.map((file: { text?: string }) => {
        if (!file?.text) return file;
        const { text, ...ref } = file;
        return ref;
      });
    }
  }
  if (base.quote?.text && textTokens(base.quote.text) > keep) {
    const { text, ...ref } = base.quote;
    records.quote = base.quote;
    base.quote = ref;
  }
  if (
    base.topic?.decisions?.length &&
    textTokens(JSON.stringify(base.topic.decisions)) > keep
  ) {
    records.decisions = base.topic.decisions;
    delete base.topic.decisions;
  }
  for (const key of [
    "snapshot",
    "comparison",
    "compact",
    "topics",
    "tasks",
    "commitments",
  ]) {
    if (base[key]?.length && textTokens(JSON.stringify(base[key])) > keep) {
      records[key] = base[key];
      delete base[key];
    }
  }
  return {
    base: JSON.stringify(base),
    records: Object.keys(records).length ? JSON.stringify(records) : "",
    prefix,
  };
}

// A boundary always precedes an assistant response, never a tool result. Leave
// the most recent complete batch intact, even when it contains several calls.
export function recentStart(messages: Message[], target: number) {
  let start = messages.length;
  let size = 0;
  for (let i = messages.length - 1; i > 0; i--) {
    const message = messages[i];
    size += estimateMessageTokens(message);
    if (message.role === "assistant") {
      if (start < messages.length && size > target) break;
      start = i;
    }
  }
  return start;
}

export function priorWork(messages: Message[], end: number) {
  const records = [];
  for (const message of messages.slice(0, end)) {
    if (message.role === "assistant") {
      records.push({
        assistant: contentText(message.content),
        calls: message.content
          .filter((c) => c.type === "toolCall")
          .map(({ id, name, arguments: args }) => ({ id, name, args })),
      });
    } else if (message.role === "toolResult") {
      records.push({
        result: message.toolCallId,
        tool: message.toolName,
        error: message.isError,
        text: contentText(message.content),
      });
    }
  }
  return records.length ? JSON.stringify(records) : "";
}

export function rebuild(messages: Message[], first: UserMessage, end: number) {
  const system = getCurrentSystemMessage(messages);
  const original = messages.findIndex((message) => message.role === "user");
  return [
    ...(system ? [system] : []),
    first,
    ...messages.filter(
      (message, i) =>
        message.role !== "system" &&
        i !== original &&
        (i >= end || message.role === "user"),
    ),
  ];
}

export function shortenResults(messages: Message[], chars: number) {
  const results = messages.filter((m) => m.role === "toolResult");
  if (!results.length) return messages;
  const perResult = Math.max(64, Math.floor(chars / results.length));
  if (results.every((m) => contentText(m.content).length <= perResult))
    return messages;
  return messages.map((message): Message => {
    if (message.role !== "toolResult") return message;
    const text = contentText(message.content);
    if (text.length <= perResult) return message;
    return {
      ...message,
      content: [
        { type: "text", text: "结果节选\n" + excerpt(text, perResult) },
      ],
    };
  });
}
