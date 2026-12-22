import { charge, TaskLimit } from "../tasks/limits.ts";
import { DateTime } from "luxon";
import {
  newInputTokens,
  quotaFields,
  type QuotaKey,
} from "../contracts/policies.ts";
import { Store, Problem } from "../storage/index.ts";

type Lane = "interactive" | "background" | "autonomous";

export function validateQuota(key: QuotaKey, value: unknown) {
  if (value === "") return;
  const cost = key === "cost";
  const valid =
    typeof value === "string" &&
    (cost ? /^\d+(\.\d+)?$/.test(value) : /^\d+$/.test(value)) &&
    (cost
      ? Number.isFinite(Number(value))
      : Number.isSafeInteger(Number(value)));
  if (!valid)
    throw new Problem(
      `请为「${quotaFields[key].title}」填写有效${cost ? "金额" : "整数"}，或留空。`,
    );
}

function quota(prefs: Record<string, string>, key: QuotaKey) {
  const raw = prefs[key];
  if (raw == null || raw === "") return Infinity;
  const value = Number(raw);
  return value === 0 && quotaFields[key].period === "turn" ? Infinity : value;
}

const dailyKey = {
  autonomous: "dailyAutonomous",
  background: "dailyBackground",
} as const;

export function allowance(s: Store, lane: Lane, now = Date.now()) {
  if (lane === "interactive") return Infinity;
  const prefs = s.prefs();
  const limit = quota(prefs, dailyKey[lane]);
  if (!Number.isFinite(limit) || limit === 0) return limit;
  const start = DateTime.fromMillis(now, { zone: prefs.timezone }).startOf("day");
  const row = s.db
    .prepare(
      `SELECT count(*) AS n FROM items WHERE kind='usage' AND json_extract(payload,'$.lane')=? AND json_extract(payload,'$.created')>=? AND json_extract(payload,'$.created')<?`,
    )
    .get(lane, start.toMillis(), start.plus({ days: 1 }).toMillis()) as { n?: number } | undefined;
  return Math.max(0, limit - Number(row?.n ?? 0));
}

export function canQueueWake(store: Store, now = Date.now()) {
  const queued = store
    .queue()
    .filter(
      (message) =>
        message.source === "automation" || message.source === "delegate",
    );
  return allowance(store, "autonomous", now) > queued.length;
}

function quotaMessage(key: QuotaKey, limit: number) {
  return `已达到你设置的「${quotaFields[key].title}」${limit}。可在「设置 → 跟进与额度 → 运行额度」中调整或清空。`;
}

export class Budget {
  private store: Store;
  private id: string;
  private conversationId: string;
  private lane: Lane;
  private usage = {
    requests: 0,
    tools: 0,
    summaryRequests: 0,
    compactions: 0,
    recoveries: 0,
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    cost: 0,
    reported: false,
  };
  private taskId?: string;

  constructor(
    s: Store,
    runId: string,
    conversationId: string,
    lane: Lane,
    taskId?: string,
  ) {
    this.taskId = taskId;
    this.store = s;
    this.conversationId = conversationId;
    this.lane = lane;
    this.id = "usage_" + runId;
    const existing = s.get(this.id);
    if (existing?.kind === "usage") {
      const current = this.usage as unknown as Record<string, number | boolean>;
      for (const key of Object.keys(current))
        current[key] = existing[key] ?? current[key];
    }
    if (lane !== "interactive" && allowance(s, lane) === 0) {
      const key = dailyKey[lane];
      throw new Problem(quotaMessage(key, quota(s.prefs(), key)), 429);
    }
    s.put("usage", {
      conversationId,
      runId,
      lane,
      ...this.usage,
    }, this.id);
  }

  tool() {
    this.store.patch(this.id, { tools: ++this.usage.tools });
  }

  compact(recovery: boolean) {
    if (recovery) this.usage.recoveries++;
    this.usage.compactions++;
    this.store.patch(this.id, this.usage);
  }

  request(kind: "reply" | "summary" = "reply") {
    const usage = this.usage;
    const prefs = this.store.prefs();
    const tokens = quota(prefs, "tokens");
    const cost = quota(prefs, "cost");
    if (newInputTokens(usage) + usage.output >= tokens) {
      const message = quotaMessage("tokens", tokens);
      throw this.taskId
        ? new TaskLimit("budget_exhausted", message)
        : new Problem(message, 429);
    }
    if (usage.cost >= cost) {
      const message = quotaMessage("cost", cost);
      throw this.taskId
        ? new TaskLimit("cost_exhausted", message)
        : new Problem(message, 429);
    }
    const calls = this.taskId
      ? charge(this.store, this.taskId, 1, 0)
      : Infinity;
    if (kind === "summary") usage.summaryRequests++;
    this.store.patch(this.id, {
      requests: ++usage.requests,
      summaryRequests: usage.summaryRequests,
    });
    if (prefs.tellBudget === "always" && Number.isFinite(calls)) return calls;
  }

  record(usage: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    cost: { total: number };
  }) {
    for (const key of ["input", "output", "cacheRead", "cacheWrite"] as const)
      this.usage[key] += usage[key] || 0;
    if (this.taskId && usage.cost.total)
      charge(this.store, this.taskId, 0, usage.cost.total);
    this.usage.cost += usage.cost.total || 0;
    this.usage.reported = true;
    this.store.patch(this.id, this.usage);
  }

  recordContext(used?: number, window?: number) {
    const validUsed =
      typeof used === "number" && Number.isFinite(used) && used >= 0
        ? Math.round(used)
        : undefined;
    const validWindow =
      typeof window === "number" && Number.isFinite(window) && window > 0
        ? Math.round(window)
        : undefined;
    if (validUsed === undefined && validWindow === undefined) return;
    this.store.patch(this.id, {
      ...(validUsed !== undefined ? { contextTokens: validUsed } : {}),
      ...(validWindow !== undefined ? { contextWindow: validWindow } : {}),
    });
    if (this.lane === "background") return;
    const current = this.store.get(this.conversationId);
    if (!current) return;
    const previous = current.contextUsage as
      | { used?: number; window?: number }
      | undefined;
    this.store.patch(this.conversationId, {
      contextUsage: {
        used: validUsed ?? previous?.used,
        window: validWindow ?? previous?.window,
        lastSeq: current.lastSeq || 0,
        updated: Date.now(),
      },
    });
  }
}
