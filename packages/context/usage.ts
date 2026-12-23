import { digest, type Store } from "../storage/index.ts";
import type { Item, Message } from "../contracts/index.ts";
import { messageForAgent, type AgentMessage } from "./agentView.ts";
import {
  contextBudget,
  contextSections,
  storedContextSections,
  type ContextSection,
} from "./sections.ts";
import type { TurnContext } from "./assembly.ts";

export { compactConversation } from "../conversations/mutations.ts";

export interface ContextSectionUsage {
  id: string;
  tokens: number;
  budget: number | null;
}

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
  sections: ContextSectionUsage[];
}

export interface ContextUsageOptions {
  window?: number;
  external?: boolean;
  model?: string | null;
  /** Assembled turn context to account for exactly. */
  context?: TurnContext;
  input?: string;
  /** System prompt rendered for this turn, if already built. */
  systemPrompt?: string;
  sections?: ContextSection[];
}

type ReportedContextUsage = {
  used?: number;
  window?: number;
  lastSeq?: number;
};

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

function reportedContext(conversation: Item): ReportedContextUsage {
  const usage = conversation.contextUsage;
  if (!usage || typeof usage !== "object") return {};
  const result: ReportedContextUsage = {};
  if ("used" in usage && typeof usage.used === "number")
    result.used = usage.used;
  if ("window" in usage && typeof usage.window === "number")
    result.window = usage.window;
  if ("lastSeq" in usage && typeof usage.lastSeq === "number")
    result.lastSeq = usage.lastSeq;
  return result;
}

export function contextUsage(
  s: Store,
  conversationId: string,
  options: ContextUsageOptions = {},
): ContextUsage {
  const conversation = s.need(conversationId, "conversation");
  const reported = reportedContext(conversation);
  const external = !!options.external;
  const after = conversation.compactThrough || 0;
  const recapKey = "recap_" + digest([conversationId, "all"]);
  const cached = s.get(recapKey);
  const useRecap = cached && cached.after === after;
  const from = useRecap ? cached.through : after;

  const compact: Message[] = Array.isArray(conversation.compact)
    ? conversation.compact
    : [];

  const reportedWindow =
    typeof reported.window === "number" && reported.window > 0
      ? reported.window
      : null;
  const explicitWindow =
    typeof options.window === "number" && options.window > 0
      ? options.window
      : null;
  const window =
    explicitWindow ?? reportedWindow ?? inferContextWindow(options.model);

  let sections: ContextSection[];
  let messages = 0;
  if (options.sections) {
    sections = options.sections;
    messages = options.context?.history?.length ?? 0;
  } else if (options.context) {
    sections = contextSections(options.context, options.input ?? "", {
      window: window ?? Infinity,
      systemPrompt: options.systemPrompt,
    });
    messages = options.context.history?.length ?? 0;
  } else {
    const historyRows: AgentMessage[] = [];
    for (const row of s.history(conversationId, "", from))
      historyRows.push(messageForAgent(row));
    messages = historyRows.length;
    const seed = conversation.seedId
      ? s.get(String(conversation.seedId))
      : undefined;
    sections = storedContextSections({
      earlier:
        useRecap && typeof cached?.text === "string" ? cached.text : undefined,
      seed: typeof seed?.summary === "string" ? seed.summary : undefined,
      compact: compact.map(messageForAgent),
      history: historyRows,
      budget: contextBudget(window ?? Infinity),
    });
  }
  const estimated = sections.reduce(
    (total, section) => total + section.tokens,
    0,
  );

  const reportedUsed =
    typeof reported.used === "number" && reported.used >= 0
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
    (reported.lastSeq ?? -1) === (conversation.lastSeq || 0) &&
    after <= (reported.lastSeq ?? 0)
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
    sections: sections.map((section) => ({
      id: section.id,
      tokens: section.tokens,
      budget: section.budget,
    })),
  };
}
