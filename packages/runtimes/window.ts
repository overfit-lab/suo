import type { TurnContext } from "../context/assembly.ts";
import {
  isContextOverflow,
  contentText,
  type Api,
  type Model,
  type Message,
} from "@earendil-works/pi-ai";
import {
  estimateContextTokens,
  estimateMessageTokens,
} from "@earendil-works/pi-ai/utils/estimate";
import { textTokens } from "../context/tokens.ts";
import type { Request } from "./index.ts";
import { excerpt, type Summarize } from "./summary.ts";
import {
  priorWork,
  activeTurn,
  replay,
  prompt,
  rebuild,
  recentStart,
  shortenResults,
  splitContext,
} from "./transcript.ts";

const share = 0.8;
const prepareAt = 0.7;
const fallbackThreshold = 150_000;
const maxRecoveries = 2;
const recentShare = 0.2;

type Draft = {
  base: TurnContext;
  end: number;
  summary: Promise<{ notes: string; earlier?: string; last?: string }>;
  cancel: AbortController;
};

// Only accept limits reported as limits, never the requested token count or
// the size of a rejected HTTP body. The correction belongs to this run.
function reportedWindow(error: string) {
  const match =
    error.match(
      /(?:maximum (?:context|prompt) length(?: is| of)?|context window(?: is| of)?|maximum (?:number of )?tokens allowed|maximum allowed input length of|configured context size is)\s*[:(]?\s*([\d,]+)/i,
    ) ?? error.match(/>\s*([\d,]+)\s*maximum/i);
  const size = Number(match?.[1].replaceAll(",", ""));
  return Number.isSafeInteger(size) && size > 0 ? size : undefined;
}

export class RunWindow {
  private req: Request;
  private model: Model<Api>;
  private write: Summarize;
  private base: TurnContext;
  private notes = "";
  private pending?: Draft;
  private recoveries = 0;
  private recovered = false;
  size: number;

  constructor(req: Request, model: Model<Api>, write: Summarize) {
    this.model = model;
    const window = model.contextWindow;
    this.req = req;
    this.write = write;
    this.base = req.context;
    this.size = window > 0 ? window : fallbackThreshold / share;
  }

  history() {
    return replay(this.base, this.model);
  }
  current() {
    return prompt(this.base, this.req.input, this.notes);
  }

  private draft(transcript: Message[], emergency: boolean): Draft | undefined {
    const messages = activeTurn(transcript, this.base);
    const keep = emergency ? 0 : Math.min(40_000, this.size * recentShare);
    const boundary = recentStart(messages, keep);
    const end = messages.slice(0, boundary).some((m) => m.role === "assistant")
      ? boundary
      : recentStart(messages, 0);
    const { base, records, prefix } = splitContext(this.base, keep);
    const work = priorWork(messages, end);
    if (!prefix && !records && !work) return;
    const cancel = new AbortController();
    const signal = AbortSignal.any([this.req.signal, cancel.signal]);
    const write = (source: string) =>
      this.write(source, this.size, signal).catch(() => undefined);
    const fallback = (source: string) =>
      "原文节选\n" +
      excerpt(source, Math.max(64, Math.floor(this.size * 0.08)));
    const summarize = async () => {
      const earlier = prefix && (await write(prefix.source));
      let notes = this.notes;
      if ((records || work) && !signal.aborted) {
        const source = [notes, records, work].filter(Boolean).join("\n");
        notes = (await write(source)) ?? fallback(source);
      }
      // An excerpt lets the current turn proceed but cannot replace a complete
      // history summary on the next turn.
      return {
        notes,
        earlier: earlier ?? (prefix && fallback(prefix.source)),
        last: earlier && prefix?.last,
      };
    };
    return { base, end, summary: summarize(), cancel };
  }

  // Pi supplies an append-only transcript between compactions. A prepared draft
  // covers only its original prefix. Steering and later receipts remain live.
  private async compact(messages: Message[], emergency: boolean) {
    const previous = messages;
    const draft = this.pending ?? this.draft(messages, emergency);
    if (draft) {
      const { notes, earlier, last } = await draft.summary;
      this.req.signal.throwIfAborted();
      this.notes = notes;
      const prior = this.base;
      this.base = earlier ? { ...draft.base, earlier } : draft.base;
      if (earlier && last) this.req.saveHistory?.(last, earlier);
      this.pending = undefined;
      messages = rebuild(
        messages,
        prior,
        [...this.history(), this.current()],
        draft.end,
      );
    }
    const size = messages.reduce((sum, m) => sum + estimateMessageTokens(m), 0);
    if (emergency || size >= this.size * share) {
      const allowance = Math.floor(
        (this.size * recentShare) / 2 ** (emergency ? this.recoveries : 0),
      );
      messages = shortenResults(messages, allowance);
    }
    if (messages !== previous || emergency) this.req.budget?.compact(emergency);
    return messages;
  }

  async prepare(messages: Message[]) {
    this.req.signal.throwIfAborted();
    if (this.recovered) {
      this.recovered = false;
      return messages;
    }
    // This estimate starts with the latest response's usage (including cache
    // reads), then adds only messages appended since that response.
    const { usageTokens, lastUsageIndex } = estimateContextTokens(messages);
    let used = usageTokens;
    for (let i = (lastUsageIndex ?? -1) + 1; i < messages.length; i++) {
      const message = messages[i];
      used +=
        message.role === "user" && typeof message.content === "string"
          ? textTokens(message.content)
          : message.role === "assistant"
            ? Math.max(
                textTokens(contentText(message.content)),
                estimateMessageTokens(message),
              )
            : estimateMessageTokens(message);
    }
    const threshold = this.size * share;
    if (used >= threshold) return this.compact(messages, false);
    if (!this.pending && used >= threshold * prepareAt)
      this.pending = this.draft(messages, false);
    return messages;
  }

  async recover(messages: Message[]) {
    const failure = messages.at(-1);
    if (failure?.role !== "assistant" || !isContextOverflow(failure, this.size))
      return;
    if (this.recoveries >= maxRecoveries)
      throw new Error(
        "整理上下文后仍超出模型可处理的范围。请分段发送内容，或选择上下文更长的模型。",
      );
    this.recoveries++;
    const reported = reportedWindow(failure.errorMessage || "");
    if (reported) this.size = Math.min(this.size, reported);
    this.dispose();
    this.recovered = true;
    return this.compact(messages.slice(0, -1), true);
  }

  dispose() {
    this.pending?.cancel.abort();
    this.pending = undefined;
  }
}
