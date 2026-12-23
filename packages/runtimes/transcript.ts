import {
  type Message,
  type Model,
  type Api,
  type AssistantMessage,
} from "@earendil-works/pi-ai";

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
