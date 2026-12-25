import type { DatabaseSync } from "node:sqlite";

export interface UsageRecord {
  id: string;
  runId: string;
  conversationId: string;
  lane: string;
  created: number;
  updated: number;
  requests: number;
  tools: number;
  summaryRequests: number;
  compactions: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cost: number;
  reported: boolean;
  contextTokens?: number;
  contextWindow?: number;
}

export interface UsagePatch {
  requests?: number;
  tools?: number;
  summaryRequests?: number;
  compactions?: number;
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite?: number;
  cost?: number;
  reported?: boolean;
  contextTokens?: number;
  contextWindow?: number;
}

export interface TreeTraceRecord {
  id: string;
  conversationId: string;
  phase: string;
  treeRevision: number;
  updated: number;
  trace: { path: string; status: string }[];
  versions: Record<string, number>;
}

function asRecord(row: unknown): Record<string, unknown> | undefined {
  return row && typeof row === "object"
    ? (row as Record<string, unknown>)
    : undefined;
}

function mapUsage(raw: unknown): UsageRecord | undefined {
  const row = asRecord(raw);
  if (!row) return undefined;
  return {
    id: String(row.id),
    runId: String(row.run_id),
    conversationId: String(row.conversation),
    lane: String(row.lane),
    created: Number(row.created),
    updated: Number(row.updated),
    requests: Number(row.requests),
    tools: Number(row.tools),
    summaryRequests: Number(row.summary_requests),
    compactions: Number(row.compactions),
    input: Number(row.input_tokens),
    output: Number(row.output_tokens),
    cacheRead: Number(row.cache_read),
    cacheWrite: Number(row.cache_write),
    cost: Number(row.cost),
    reported: Boolean(row.reported),
    ...(row.context_tokens != null
      ? { contextTokens: Number(row.context_tokens) }
      : {}),
    ...(row.context_window != null
      ? { contextWindow: Number(row.context_window) }
      : {}),
  };
}

export class UsageStore {
  private db: DatabaseSync;
  private emit: (type: string, conversationId: string, ref: string) => void;

  constructor(
    db: DatabaseSync,
    emit: (type: string, conversationId: string, ref: string) => void,
  ) {
    this.db = db;
    this.emit = emit;
  }

  get(runId: string): UsageRecord | undefined {
    return mapUsage(
      this.db
        .prepare("SELECT * FROM usage_records WHERE run_id=?")
        .get(runId),
    );
  }

  byRunIds(conversations: string[], runIds: string[]): UsageRecord[] {
    if (!conversations.length || !runIds.length) return [];
    const rows = this.db
      .prepare(
        `SELECT * FROM usage_records
         WHERE conversation IN (SELECT value FROM json_each(?))
           AND run_id IN (SELECT value FROM json_each(?))`,
      )
      .all(JSON.stringify(conversations), JSON.stringify(runIds));
    return rows.map((row) => mapUsage(row)!).filter(Boolean);
  }

  all(conversationId?: string, limit = -1): UsageRecord[] {
    const rows =
      conversationId === undefined
        ? this.db
            .prepare(
              "SELECT * FROM usage_records ORDER BY updated DESC, rowid DESC LIMIT ?",
            )
            .all(limit)
        : this.db
            .prepare(
              "SELECT * FROM usage_records WHERE conversation=? ORDER BY updated DESC, rowid DESC LIMIT ?",
            )
            .all(conversationId, limit);
    return rows.map((row) => mapUsage(row)!).filter(Boolean);
  }

  countByLane(lane: string, startMs: number, endMs: number): number {
    const row = asRecord(
      this.db
        .prepare(
          "SELECT count(*) AS n FROM usage_records WHERE lane=? AND created>=? AND created<?",
        )
        .get(lane, startMs, endMs),
    );
    return Number(row?.n ?? 0);
  }

  upsert(
    runId: string,
    conversationId: string,
    lane: string,
    values: UsagePatch,
    announce = true,
  ): UsageRecord {
    const existing = this.get(runId);
    const id = "usage_" + runId;
    const now = Date.now();
    const created = existing?.created ?? now;
    const merged: UsageRecord = {
      id,
      runId,
      conversationId,
      lane,
      created,
      updated: now,
      requests: values.requests ?? existing?.requests ?? 0,
      tools: values.tools ?? existing?.tools ?? 0,
      summaryRequests: values.summaryRequests ?? existing?.summaryRequests ?? 0,
      compactions: values.compactions ?? existing?.compactions ?? 0,
      input: values.input ?? existing?.input ?? 0,
      output: values.output ?? existing?.output ?? 0,
      cacheRead: values.cacheRead ?? existing?.cacheRead ?? 0,
      cacheWrite: values.cacheWrite ?? existing?.cacheWrite ?? 0,
      cost: values.cost ?? existing?.cost ?? 0,
      reported: values.reported ?? existing?.reported ?? false,
      contextTokens: values.contextTokens ?? existing?.contextTokens,
      contextWindow: values.contextWindow ?? existing?.contextWindow,
    };
    this.db
      .prepare(
        `INSERT OR REPLACE INTO usage_records(
           id, run_id, conversation, lane, created, updated,
           requests, tools, summary_requests, compactions,
           input_tokens, output_tokens, cache_read, cache_write,
           cost, reported, context_tokens, context_window
         ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        merged.id,
        merged.runId,
        merged.conversationId,
        merged.lane,
        merged.created,
        merged.updated,
        merged.requests,
        merged.tools,
        merged.summaryRequests,
        merged.compactions,
        merged.input,
        merged.output,
        merged.cacheRead,
        merged.cacheWrite,
        merged.cost,
        merged.reported ? 1 : 0,
        merged.contextTokens ?? null,
        merged.contextWindow ?? null,
      );
    if (announce)
      this.emit(existing ? "usage.updated" : "usage.created", conversationId, id);
    return merged;
  }

  patch(runId: string, changes: UsagePatch, announce = false): UsageRecord | undefined {
    const existing = this.get(runId);
    if (!existing) return undefined;
    return this.upsert(
      runId,
      existing.conversationId,
      existing.lane,
      changes,
      announce,
    );
  }
}

export class TreeTraceStore {
  private db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  latest(): TreeTraceRecord | undefined {
    const row = asRecord(
      this.db
        .prepare("SELECT * FROM tree_traces WHERE id='last_tree_trace'")
        .get(),
    );
    if (!row || typeof row.payload !== "string") return undefined;
    const payload = JSON.parse(row.payload) as {
      trace?: { path: string; status: string }[];
      versions?: Record<string, number>;
    };
    return {
      id: String(row.id),
      conversationId: String(row.conversation),
      phase: String(row.phase),
      treeRevision: Number(row.tree_revision),
      updated: Number(row.updated),
      trace: Array.isArray(payload.trace) ? payload.trace : [],
      versions: payload.versions ?? {},
    };
  }

  save(input: {
    conversationId: string;
    phase: string;
    treeRevision: number;
    trace: { path: string; status: string }[];
    versions: Record<string, number>;
  }): void {
    const now = Date.now();
    this.db
      .prepare("INSERT OR REPLACE INTO tree_traces VALUES(?,?,?,?,?,?)")
      .run(
        "last_tree_trace",
        input.conversationId,
        input.phase,
        input.treeRevision,
        now,
        JSON.stringify({ trace: input.trace, versions: input.versions }),
      );
  }
}

export class FeedSeenStore {
  private db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  get(feedId: string): string[] {
    const row = asRecord(
      this.db
        .prepare("SELECT ids_json FROM feed_seen WHERE feed_id=?")
        .get(feedId),
    );
    if (!row || typeof row.ids_json !== "string") return [];
    const parsed = JSON.parse(row.ids_json) as unknown;
    return Array.isArray(parsed)
      ? parsed.filter((value): value is string => typeof value === "string")
      : [];
  }

  save(feedId: string, ids: string[], updated = Date.now()): void {
    this.db
      .prepare("INSERT OR REPLACE INTO feed_seen VALUES(?,?,?)")
      .run(feedId, updated, JSON.stringify(ids));
  }

  delete(feedId: string): void {
    this.db.prepare("DELETE FROM feed_seen WHERE feed_id=?").run(feedId);
  }
}
