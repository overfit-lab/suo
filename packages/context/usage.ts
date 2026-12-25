import { forkContext } from "../conversations/fork.ts";
import { currentSession } from "../runtimes/conversationSession.ts";
import { transportOf } from "../contracts/models.ts";
import { timelineRows, timelineEnd } from "./timeline.ts";
import { type Store } from "../storage/index.ts";
import type { Item } from "../contracts/index.ts";
import { messageForAgent, type AgentMessage } from "./agentView.ts";
import {
  contextBudget,
  contextSections,
  storedContextSections,
  type ContextSection,
} from "./sections.ts";
import type { TurnContext } from "./assembly.ts";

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
  canCompact: boolean;
  compaction?: string;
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

export function reportedContext(conversation: Item): ReportedContextUsage {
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
  const session = currentSession(s, conversationId);
  const operation = s.all("compaction", conversationId, 1)[0];
  const compaction =
    operation && operation.nativeId === session?.id
      ? operation.status
      : undefined;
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
    const historyRows: AgentMessage[] = timelineRows(
      s,
      { conversationId, id: "" },
      timelineEnd(s, conversationId),
      conversation.contextAfter,
    ).rows.map(messageForAgent);
    messages = historyRows.length;
    sections = storedContextSections({
      seed: forkContext(s, conversation)?.text,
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
  if (external || session) {
    if (reportedUsed !== null) {
      used = reportedUsed;
      source = "reported";
    } else {
      used = null;
      source = "unknown";
    }
  } else if (
    reportedUsed !== null &&
    (reported.lastSeq ?? -1) === (conversation.lastSeq || 0)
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

  const agg = s.db
    .prepare(
      `SELECT
        coalesce(sum(cast(json_extract(payload,'$.cacheRead') AS INTEGER)), 0) AS cacheRead,
        coalesce(sum(
          cast(json_extract(payload,'$.input') AS INTEGER) +
          cast(json_extract(payload,'$.cacheRead') AS INTEGER) +
          cast(json_extract(payload,'$.cacheWrite') AS INTEGER)
        ), 0) AS cacheTotal
       FROM items
       WHERE kind='usage' AND conversation=?
         AND coalesce(json_extract(payload,'$.reported'), 0) != 0
         AND coalesce(json_extract(payload,'$.lane'), '') != 'background'`,
    )
    .get(conversationId) as
    | { cacheRead?: number; cacheTotal?: number }
    | undefined;
  const cacheRead = Number(agg?.cacheRead ?? 0);
  const cacheTotal = Number(agg?.cacheTotal ?? 0);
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
    compaction,
    canCompact:
      !!session &&
      transportOf(session.backend) === "pi" &&
      !conversation.archived,
    sections: sections.map((section) => ({
      id: section.id,
      tokens: section.tokens,
      budget: section.budget,
    })),
  };
}
