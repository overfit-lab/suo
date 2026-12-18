import {
  contentText,
  getCurrentSystemMessage,
  type Message,
  type Model,
  type Api,
  type UserMessage,
} from "@earendil-works/pi-ai";
import { estimateMessageTokens } from "@earendil-works/pi-ai/utils/estimate";
import { textTokens } from "../context/tokens.ts";
import { excerpt } from "./summary.ts";

import type { TurnContext } from "../context/assembly.ts";
import { historyText, renderTurn } from "./prompt.ts";

// Rebuild from the visible database timeline on each turn. Rewinds, permission
// changes and forgotten facts must take effect before sending anything upstream.
export function replay(context: TurnContext, model: Model<Api>): Message[] {
  return (context.history ?? []).map((row): Message => {
    const text = historyText(row);
    if (row.role !== "assistant")
      return { role: "user", content: text, timestamp: row.created };
    return {
      role: "assistant",
      content: [{ type: "text", text }],
      timestamp: row.created,
      api: model.api,
      provider: model.provider,
      model: model.id,
      stopReason: "stop",
      usage: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
    };
  });
}
export function prompt(
  context: TurnContext,
  input: string,
  summary?: string,
): UserMessage {
  return {
    role: "user",
    content: renderTurn(context, input, summary),
    timestamp: Date.now(),
  };
}

// Keep the task and references needed to look up the original material.
export function splitContext(data: TurnContext, keep: number) {
  const { history, earlier, ...rest } = data;
  const base: TurnContext = { ...rest };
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
      base.files = base.files.map((file) => ({ ...file, text: undefined }));
    }
  }
  if (base.quote?.text && textTokens(base.quote.text) > keep) {
    records.quote = base.quote;
    base.quote = { ...base.quote, text: "（见摘要）" };
  }
  if (
    base.topic?.decisions?.length &&
    textTokens(JSON.stringify(base.topic.decisions)) > keep
  ) {
    records.decisions = base.topic.decisions;
    base.topic = { ...base.topic, decisions: undefined };
  }
  for (const key of [
    "snapshot",
    "comparison",
    "compact",
    "topics",
    "tasks",
    "commitments",
    "actions",
    "memory",
    "extra",
  ] as const) {
    if (base[key]?.length && textTokens(JSON.stringify(base[key])) > keep) {
      records[key] = base[key];
      delete base[key];
    }
  }
  return {
    base,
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

// Work boundaries count only this turn, independently of restored history
// and the system updates Pi inserts when new tools are discovered.
export function activeTurn(messages: Message[], base: TurnContext) {
  return messages
    .filter((m) => m.role !== "system")
    .slice(base.history?.length ?? 0);
}
export function rebuild(
  messages: Message[],
  previous: TurnContext,
  start: Message[],
  end: number,
) {
  const system = getCurrentSystemMessage(messages);
  return [
    ...(system ? [system] : []),
    ...start,
    ...activeTurn(messages, previous).filter(
      (message, i) => i > 0 && (i >= end || message.role === "user"),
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
