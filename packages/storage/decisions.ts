import type { DatabaseSync } from "node:sqlite";
import type { Item } from "../contracts/index.ts";
import { ensure, uid } from "./primitives.ts";
import { pruneDecisionBucket } from "./schema.ts";

function parse(row: unknown): Item | undefined {
  if (!row || typeof row !== "object") return undefined;
  const payload = (row as Record<string, unknown>).payload;
  return typeof payload === "string" ? (JSON.parse(payload) as Item) : undefined;
}

export class DecisionStore {
  private db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  get(id: string): Item | undefined {
    return parse(
      this.db.prepare("SELECT payload FROM decisions WHERE id=?").get(id),
    );
  }

  query(conversationId: string, event: string, phase: string): Item[] {
    const rows = this.db
      .prepare(
        "SELECT payload FROM decisions WHERE conversation=? AND title=? AND phase=? ORDER BY updated DESC,rowid DESC LIMIT 200",
      )
      .all(conversationId, event, phase);
    return rows.map((row) => parse(row)!).reverse();
  }

  all(status?: string): Item[] {
    const rows = status
      ? this.db
          .prepare(
            "SELECT payload FROM decisions WHERE status=? ORDER BY updated ASC,rowid ASC",
          )
          .all(status)
      : this.db
          .prepare(
            "SELECT payload FROM decisions ORDER BY updated DESC,rowid DESC",
          )
          .all();
    return rows.map((row) => parse(row)!);
  }

  put(patch: Record<string, unknown>, id = uid("decision")): Item {
    const old = this.get(id);
    const now = Date.now();
    const row = {
      title: "",
      conversationId: "",
      phase: "event",
      status: "completed",
      eventId: "",
      ...old,
      ...patch,
      id,
      kind: "decision",
      created: old?.created ?? now,
      updated: now,
      revision: (old?.revision ?? 0) + 1,
    } as Item;
    const conversation = String(row.conversationId ?? "");
    const title = String(row.title ?? "");
    const phase = String(row.phase ?? "event");
    const status = String(row.status ?? "completed");
    const eventId = String(row.eventId ?? "");
    this.db
      .prepare("INSERT OR REPLACE INTO decisions VALUES(?,?,?,?,?,?,?,?)")
      .run(
        id,
        conversation,
        title,
        phase,
        status,
        eventId,
        now,
        JSON.stringify(row),
      );
    if (!old) pruneDecisionBucket(this.db, conversation, title, phase);
    return row;
  }

  patch(id: string, changes: Record<string, unknown>): Item {
    const old = this.get(id);
    ensure(old, "Decision not found or deleted", 404);
    return this.put(changes, id);
  }

  delete(id: string): void {
    this.db.prepare("DELETE FROM decisions WHERE id=?").run(id);
  }
}
