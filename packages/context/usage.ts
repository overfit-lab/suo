import { digest, type Store } from "../storage/index.ts";
import type { Message } from "../contracts/index.ts";
import { messageForAgent } from "./agentView.ts";
import { textTokens } from "./tokens.ts";
import { invalidateSessions } from "../runtimes/session.ts";

export interface ContextUsage {
  used: number | null;
  window: number | null;
  remaining: number | null;
  ratio: number | null;
  cacheHitRate: number | null;
  cacheRead: number;
  cacheTotal: number;
  source: "reported" | "estimated" | "unknown";
  external: boolean;
  messages: number;
  compacted: number;
  canCompact: boolean;
}

export interface ContextUsageOptions {
  window?: number;
  external?: boolean;
  model?: string | null;
}

const CONTEXT_WINDOW_PATTERN =
  /(?:\[|\bcontext=)(\d+(?:\.\d+)?)([km])(?:\]|,|\b)/i;

export function inferContextWindow(model?: string | null): number | null {
  const text = String(model ?? "").trim();
  if (!text) return null;
  const match = CONTEXT_WINDOW_PATTERN.exec(text);
  if (!match) return null;
  const amount = Number(match[1]);
  const unit = match[2].toLowerCase();
  const size = Math.round(amount * (unit === "m" ? 1_000_000 : 1_000));
  return size >= 1000 ? size : null;
}

export function contextUsage(
  s: Store,
  conversationId: string,
  options: ContextUsageOptions = {},
): ContextUsage {
  const conversation = s.need(conversationId, "conversation");
  const external = !!options.external;
  const after = conversation.compactThrough || 0;
  const recapKey = "recap_" + digest([conversationId, "all"]);
  const cached = s.get(recapKey);
  const useRecap = cached && cached.after === after;
  const from = useRecap ? cached.through : after;

  let estimated = 0;
  let messages = 0;
  if (useRecap && cached.text) estimated += textTokens(String(cached.text));
  const compact = (conversation.compact as Message[] | undefined) ?? [];
  if (compact.length)
    estimated += textTokens(JSON.stringify(compact.map(messageForAgent)));
  const seed = conversation.seedId ? s.get(String(conversation.seedId)) : undefined;
  if (seed?.summary) estimated += textTokens(String(seed.summary));

  for (const row of s.history(conversationId, "", from)) {
    messages++;
    estimated += textTokens(JSON.stringify(messageForAgent(row)));
  }

  const reported = conversation.contextUsage as
    | { used?: number; window?: number; lastSeq?: number }
    | null
    | undefined;
  const reportedWindow =
    typeof reported?.window === "number" && reported.window > 0
      ? reported.window
      : null;
  const explicitWindow =
    typeof options.window === "number" && options.window > 0
      ? options.window
      : null;
  const window =
    explicitWindow ?? reportedWindow ?? inferContextWindow(options.model);
  const reportedUsed =
    typeof reported?.used === "number" && reported.used >= 0
      ? reported.used
      : null;

  let used: number | null;
  let source: ContextUsage["source"];
  if (external) {
    if (reportedUsed !== null) {
      used = reportedUsed;
      source = "reported";
    } else {
      used = null;
      source = "unknown";
    }
  } else if (
    reportedUsed !== null &&
    (reported?.lastSeq ?? -1) === (conversation.lastSeq || 0) &&
    after <= (reported?.lastSeq ?? 0)
  ) {
    used = reportedUsed;
    source = "reported";
  } else {
    used = estimated;
    source = "estimated";
  }
  const remaining =
    used !== null && window !== null ? Math.max(0, window - used) : null;
  const ratio =
    used !== null && window !== null && window > 0
      ? Math.min(1, used / window)
      : null;

  let cacheRead = 0;
  let cacheTotal = 0;
  for (const row of s.all("usage", conversationId)) {
    if (!row.reported || row.lane === "background") continue;
    const input = Number(row.input) || 0;
    const read = Number(row.cacheRead) || 0;
    const write = Number(row.cacheWrite) || 0;
    cacheRead += read;
    cacheTotal += input + read + write;
  }
  const cacheHitRate =
    cacheTotal > 0 ? Math.min(1, cacheRead / cacheTotal) : null;
  return {
    used,
    window,
    remaining,
    ratio,
    cacheHitRate,
    cacheRead,
    cacheTotal,
    source,
    external,
    messages,
    compacted: compact.length,
    canCompact: messages > 0,
  };
}

export function compactConversation(s: Store, conversationId: string) {
  const conversation = s.need(conversationId, "conversation");
  const history = s.messages(conversationId, Number.MAX_SAFE_INTEGER, 200);
  const snapshot = history
    .filter((message) => !message.meta.suppressed && message.status === "done")
    .slice(-20)
    .map((message) => ({
      ...message,
      text: message.text.slice(0, 280),
      meta: {},
    }));
  const recapKey = "recap_" + digest([conversationId, "all"]);
  if (s.get(recapKey)) s.del(recapKey);
  s.patch(conversationId, {
    compact: snapshot,
    compactThrough: conversation.lastSeq || 0,
    contextUsage: null,
  });
  invalidateSessions(s, conversationId);
  return {
    count: snapshot.length,
    message: `已保留 ${snapshot.length} 条近期记录摘要。原文仍可搜索。`,
  };
}
