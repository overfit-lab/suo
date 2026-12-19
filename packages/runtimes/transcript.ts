import {
  contentText,
  type Message,
  type Model,
  type Api,
  type AssistantMessage,
} from "@earendil-works/pi-ai";
import { textTokens } from "../context/tokens.ts";
import { excerpt } from "./summary.ts";

import type { TurnContext } from "../context/assembly.ts";
import { historyText } from "./prompt.ts";

export function replay(context: TurnContext, model: Model<Api>): Message[] {
  return (context.history ?? []).map((row): Message => {
    const text = historyText(row, context.timezone);
    if (row.role !== "assistant")
      return { role: "user", content: text, timestamp: row.created };
    return assistantText(model, text, row.created);
  });
}
export function assistantText(
  model: Model<Api>,
  text: string,
  timestamp = Date.now(),
): AssistantMessage {
  return {
    role: "assistant",
    content: text ? [{ type: "text", text }] : [],
    timestamp,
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
}
export function splitHistory(
  { history = [], earlier }: TurnContext,
  keep: number,
) {
  let start = history.length;
  while (start > 0) {
    const tokens = textTokens(JSON.stringify(history[start - 1]));
    if (tokens > keep) break;
    keep -= tokens;
    start--;
  }
  if (!start) return;
  return {
    last: history[start - 1].id,
    source: JSON.stringify({ earlier, history: history.slice(0, start) }),
    recent: history.slice(start),
  };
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
        { type: "text", text: "Result excerpt\n" + excerpt(text, perResult) },
      ],
    };
  });
}
