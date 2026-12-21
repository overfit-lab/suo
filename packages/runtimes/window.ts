import {
  contentText,
  getCurrentSystemMessage,
  type Message,
} from "@earendil-works/pi-ai";
import { estimateContextTokens } from "@earendil-works/pi-ai/utils/estimate";
import { textTokens } from "../context/tokens.ts";
import { resetNestedInstructions } from "../tools/guidance.ts";
import type { TurnContext } from "../context/assembly.ts";
import type { Request } from "./index.ts";
import { excerpt, type Summarize } from "./summary.ts";
import { priorWork, shortenResults, splitHistory } from "./transcript.ts";

export async function handoff(
  data: TurnContext,
  req: Request,
  size: number,
  write: Summarize,
) {
  if (
    !data.history?.length ||
    textTokens(JSON.stringify(data.history)) < size * 0.8
  )
    return data;
  const prefix = splitHistory(data, Math.floor(size * 0.2));
  if (!prefix) return data;
  const summary = await write(prefix.source, size, req.signal).catch(
    () => undefined,
  );
  req.signal.throwIfAborted();
  if (summary) req.saveHistory?.(prefix.last, summary);
  return {
    ...data,
    history: prefix.recent,
    earlier: summary ?? excerpt(prefix.source, Math.floor(size * 0.08)),
  };
}

export function requestGuard(
  req: Request,
  current: string,
  size: number,
  write: Summarize,
) {
  const cancel = new AbortController();
  const signal = AbortSignal.any([req.signal, cancel.signal]);
  let retries = 0;
  let draft: { summary: Promise<string>; end: number } | undefined;
  let applied = false;
  const summarize = (text: string) =>
    write(text, size, signal).catch(() =>
      excerpt(text, Math.floor(size * 0.08)),
    );
  async function prepare(messages: Message[], overflow = false) {
    const visible = messages.filter((message) => message.role !== "system");
    const start = visible.findLastIndex(
      (message) =>
        message.role === "user" && contentText(message.content) === current,
    );
    const system = getCurrentSystemMessage(messages);
    const active = visible.slice(Math.max(0, start));
    const { usageTokens } = estimateContextTokens(messages);
    const high = usageTokens >= size * 0.8;
    if (overflow) {
      if (++retries > 2)
        throw new Error(
          "Context still exceeds the model limit after compaction. Send content in smaller parts or choose a model with a larger context window.",
        );
      req.budget?.compact(true);
    }
    if (!draft && (overflow || usageTokens >= size * 0.56)) {
      const last = active.findLastIndex(
        (message) => message.role === "assistant",
      );
      const end = last < 0 ? active.length : last;
      const work = priorWork(active, end);
      const earlier =
        overflow && start > 0 ? JSON.stringify(visible.slice(0, start)) : "";
      if (work || earlier)
        draft = {
          summary: summarize([earlier, work].filter(Boolean).join("\n")),
          end,
        };
    }
    if (!overflow && !high && !applied) return messages;
    if (!applied || overflow) resetNestedInstructions(req.tools);
    if (!draft) return shortenResults(messages, Math.floor(size * 0.1));
    const notes = await draft.summary;
    signal.throwIfAborted();
    if (!applied && !overflow) req.budget?.compact(false);
    applied = true;
    const keep = active.filter(
      (message, index) => message.role === "user" || index >= draft!.end,
    );
    const prefix: Message[] = [
      ...(system ? [system] : []),
      ...(!overflow && start > 0 ? visible.slice(0, start) : []),
      {
        role: "user",
        content: `[Earlier work summary, reference only]\n${notes}`,
        timestamp: Date.now(),
      },
    ];
    return shortenResults([...prefix, ...keep], Math.floor(size * 0.1));
  }
  return { prepare, dispose: () => cancel.abort() };
}
