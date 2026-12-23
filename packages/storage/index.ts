import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { mkdirSync, chmodSync } from "node:fs";
import { EventEmitter } from "node:events";
import type { Message, Item } from "../contracts/index.ts";
import { defaultTimezone } from "../context/time.ts";
import {
  skillTimeoutDefaults,
  skillTimeoutPreferenceKeys,
} from "../contracts/skills.ts";
import { digest, ensure, Problem, uid } from "./primitives.ts";

export * from "./primitives.ts";

function record(row: unknown): Record<string, unknown> | undefined {
  return row && typeof row === "object"
    ? (row as Record<string, unknown>)
    : undefined;
}

function parse(row: unknown): Item | undefined {
  const value = record(row);
  if (!value || typeof value.payload !== "string") return undefined;
  return JSON.parse(value.payload) as Item;
}

function message(row: unknown): Message {
  const value = record(row);
  if (!value) throw new Problem("Message row is missing");
  return {
    id: String(value.id),
    conversationId: String(value.conversation),
    seq: Number(value.seq),
    role: String(value.role) as Message["role"],
    text: String(value.text),
    source: String(value.source),
    status: String(value.status),
    created: Number(value.created),
    meta: JSON.parse(String(value.meta)) as Record<string, unknown>,
  };
}

const visibleHistory = `m.status='done' AND coalesce(json_extract(m.meta,'$.suppressed'),0)=0`;

export class Store {
  db: DatabaseSync;
  events = new EventEmitter();
  home: string;
  pending: {
    id: number;
    type: string;
    conversationId: string;
    ref: string;
    at: number;
  }[] | null = null;

  constructor(home: string) {
    this.home = home;
    mkdirSync(home, { recursive: true, mode: 0o700 });
    mkdirSync(join(home, "artifacts"), { recursive: true, mode: 0o700 });
    const file = join(home, "suo.sqlite");
    this.db = new DatabaseSync(file);
    chmodSync(file, 0o600);
    this.events.setMaxListeners(0);
    this.db.exec(`
      PRAGMA journal_mode=WAL;
      PRAGMA synchronous=FULL;
      PRAGMA busy_timeout=4000;
      CREATE TABLE IF NOT EXISTS clock(id INTEGER PRIMARY KEY,value INTEGER);
      CREATE TABLE IF NOT EXISTS items(
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        conversation TEXT NOT NULL DEFAULT '',
        updated INTEGER NOT NULL,
        payload TEXT NOT NULL CHECK(json_valid(payload))
      );
      CREATE INDEX IF NOT EXISTS item_kind ON items(kind,updated DESC);
      CREATE INDEX IF NOT EXISTS item_conversation ON items(kind,conversation,updated DESC);
      CREATE INDEX IF NOT EXISTS item_status ON items(kind,json_extract(payload,'$.status'),conversation);
      CREATE INDEX IF NOT EXISTS due_items ON items(kind,json_extract(payload,'$.status'),json_extract(payload,'$.at'));
      CREATE INDEX IF NOT EXISTS decisions ON items(conversation,json_extract(payload,'$.title'),json_extract(payload,'$.phase'),updated DESC) WHERE kind='decision';
      CREATE INDEX IF NOT EXISTS item_run ON items(conversation,kind,json_extract(payload,'$.runId')) WHERE kind IN ('operation','usage','native_step');
      CREATE INDEX IF NOT EXISTS notice_time ON items(json_extract(payload,'$.created') DESC,id DESC) WHERE kind='inbox';
      CREATE INDEX IF NOT EXISTS usage_time ON items(json_extract(payload,'$.lane'),json_extract(payload,'$.created')) WHERE kind='usage';
      CREATE TABLE IF NOT EXISTS messages(
        id TEXT PRIMARY KEY,
        conversation TEXT NOT NULL,
        seq INTEGER,
        role TEXT,
        text TEXT,
        created INTEGER,
        source TEXT,
        status TEXT,
        meta TEXT,
        UNIQUE(conversation,seq)
      );
      CREATE INDEX IF NOT EXISTS queue ON messages(status,created);
      CREATE VIRTUAL TABLE IF NOT EXISTS history USING fts5(text,tokenize='trigram');
      CREATE TRIGGER IF NOT EXISTS ins AFTER INSERT ON messages BEGIN
        INSERT INTO history(rowid,text) VALUES(new.rowid,new.text);
      END;
      CREATE TRIGGER IF NOT EXISTS del AFTER DELETE ON messages BEGIN
        DELETE FROM history WHERE rowid=old.rowid;
      END;
      CREATE TRIGGER IF NOT EXISTS upd AFTER UPDATE OF text ON messages BEGIN
        UPDATE history SET text=new.text WHERE rowid=old.rowid;
      END;
      CREATE TABLE IF NOT EXISTS events(
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at INTEGER,
        type TEXT,
        conversation TEXT,
        ref TEXT
      );
      CREATE TABLE IF NOT EXISTS requests(key TEXT PRIMARY KEY,hash TEXT,response TEXT,at INTEGER);
    `);
    if (!this.get("preferences"))
      this.put(
        "settings",
        {
          values: {
            timezone: defaultTimezone,
            "agent.default": "",
            "agent.model": "",
            "agent.effort": "",
            "agent.worker": "",
            "agent.workerModel": "",
            "agent.workerEffort": "",
            "search.provider": "auto",
            "web.fetch": "on",
            "web.browser": "on",
            "learning.mode": "on",
            [skillTimeoutPreferenceKeys.program]: String(
              skillTimeoutDefaults.program,
            ),
            [skillTimeoutPreferenceKeys.test]: String(
              skillTimeoutDefaults.test,
            ),
            [skillTimeoutPreferenceKeys.check]: String(
              skillTimeoutDefaults.check,
            ),
            theme: "system",
            quiet: "22:00-08:00",
          },
        },
        "preferences",
      );
  }

  tx<T>(f: () => T): T {
    if (this.pending) return f();
    this.db.exec("BEGIN IMMEDIATE");
    this.pending = [];
    let out: T;
    try {
      out = f();
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      this.pending = null;
      throw e;
    }
    const events = this.pending;
    this.pending = null;
    for (const e of events) this.events.emit("event", e);
    return out;
  }

  once<T>(key: string, body: unknown, f: () => T): T {
    return this.tx(() => {
      const hash = digest(body);
      const past = record(
        this.db.prepare("SELECT * FROM requests WHERE key=?").get(key),
      );
      if (past) {
        ensure(
          hash === past.hash,
          "The same request ID has different content",
          409,
        );
        return JSON.parse(String(past.response)) as T;
      }
      const result = f();
      this.db
        .prepare("INSERT INTO requests VALUES(?,?,?,?)")
        .run(key, hash, JSON.stringify(result), Date.now());
      return result;
    });
  }

  get(id: string): Item | undefined {
    return parse(this.db.prepare("SELECT payload FROM items WHERE id=?").get(id));
  }

  need(id: string, kind?: string): Item {
    const row = this.get(id);
    ensure(row && (!kind || kind === row.kind), "Item not found or deleted", 404);
    return row;
  }

  byStatus(kind: string, status: string, conversationId?: string, due?: number): Item[] {
    const rows = this.db
      .prepare(
        `SELECT payload FROM items WHERE kind=? AND json_extract(payload,'$.status')=? ${
          conversationId ? "AND conversation=?" : ""
        } ${due === undefined ? "" : "AND json_extract(payload,'$.at')<=?"} ORDER BY updated ASC,rowid ASC`,
      )
      .all(
        kind,
        status,
        ...(conversationId ? [conversationId] : []),
        ...(due === undefined ? [] : [due]),
      );
    return rows.map((row) => parse(row)!);
  }

  decisions(conversationId: string, event: string, phase: string): Item[] {
    const rows = this.db
      .prepare(
        `SELECT payload FROM items WHERE kind='decision' AND conversation=? AND json_extract(payload,'$.title')=? AND json_extract(payload,'$.phase')=? ORDER BY updated DESC,rowid DESC LIMIT 200`,
      )
      .all(conversationId, event, phase);
    return rows.map((row) => parse(row)!).reverse();
  }

  all(kind: string, conversationId?: string, limit = -1): Item[] {
    const rows =
      conversationId === undefined
        ? this.db
            .prepare(
              "SELECT payload FROM items WHERE kind=? ORDER BY updated DESC LIMIT ?",
            )
            .all(kind, limit)
        : this.db
            .prepare(
              "SELECT payload FROM items WHERE kind=? AND conversation=? ORDER BY updated DESC LIMIT ?",
            )
            .all(kind, conversationId, limit);
    return rows.map((row) => parse(row)!);
  }

  put(
    kind: string,
    patch: Record<string, unknown>,
    id = uid(kind),
    rev?: number,
  ): Item {
    const old = this.get(id);
    ensure(!old || kind === old.kind, "Item kind does not match", 409);
    ensure(
      rev === undefined || rev === old?.revision,
      "Item updated; refresh and try again",
      409,
    );
    const now = Date.now();
    const row = {
      title: "",
      conversationId: "",
      ...old,
      ...patch,
      id,
      kind,
      created: old?.created ?? now,
      updated: now,
      revision: (old?.revision ?? 0) + 1,
    } as Item;
    const scope =
      kind === "conversation" ? String(id) : String(row.conversationId ?? "");
    this.db
      .prepare("INSERT OR REPLACE INTO items VALUES(?,?,?,?,?)")
      .run(row.id, kind, scope, now, JSON.stringify(row));
    this.emit(
      kind + (old ? ".updated" : ".created"),
      scope,
      id,
    );
    return row;
  }

  patch(id: string, changes: Record<string, unknown>, rev?: number): Item {
    const item = this.need(id);
    return this.put(item.kind, changes, id, rev);
  }

  patchQuiet(id: string, changes: Record<string, unknown>): Item {
    const old = this.need(id);
    const row = { ...old, ...changes, id: old.id, kind: old.kind, revision: old.revision } as Item;
    const scope =
      old.kind === "conversation" ? String(id) : String(row.conversationId ?? "");
    this.db
      .prepare("UPDATE items SET conversation=?,payload=? WHERE id=?")
      .run(scope, JSON.stringify(row), id);
    return row;
  }

  del(id: string): void {
    const r = this.need(id);
    const scope = r.kind === "conversation" ? id : String(r.conversationId ?? "");
    this.db.prepare("DELETE FROM items WHERE id=?").run(id);
    this.emit(r.kind + ".deleted", scope, id);
  }

  prefs(): Record<string, string> {
    const values = this.need("preferences").values;
    ensure(record(values), "Preferences are invalid");
    const entries = Object.entries(values as Record<string, unknown>).map(
      ([key, value]) => [key, typeof value === "string" ? value : String(value)],
    );
    return Object.fromEntries(entries);
  }

  emit(type: string, conversationId: string, ref: string): void {
    const at = Date.now();
    const id = Number(
      this.db
        .prepare("INSERT INTO events(at,type,conversation,ref) VALUES(?,?,?,?)")
        .run(at, type, conversationId, ref).lastInsertRowid,
    );
    const event = { id, type, conversationId, ref, at };
    if (this.pending) this.pending.push(event);
    else this.events.emit("event", event);
  }

  cursor(): number {
    const row = record(
      this.db.prepare("SELECT IFNULL(max(id),0) n FROM events").get(),
    );
    return Number(row?.n ?? 0);
  }

  findMessage(id: string): Message | undefined {
    const row = this.db.prepare("SELECT * FROM messages WHERE id=?").get(id);
    return row ? message(row) : undefined;
  }

  currentRuns(limit: number, conversationId?: string): Item[] {
    const rows = this.db
      .prepare(
        `SELECT r.payload FROM items r
         JOIN messages m ON m.id=json_extract(r.payload,'$.messageId')
         WHERE r.kind='run' ${conversationId ? "AND r.conversation=?" : ""}
         ORDER BY r.updated DESC LIMIT ?`,
      )
      .all(...(conversationId ? [conversationId] : []), limit);
    return rows.map((row) => parse(row)!);
  }

  msg(id: string): Message {
    const row = this.findMessage(id);
    ensure(row, "Message does not exist", 404);
    return row;
  }

  *history(
    conversationId: string,
    exclude: string,
    after: number,
    through = Number.MAX_SAFE_INTEGER,
  ): Generator<Message> {
    const rows = this.db
      .prepare(
        `SELECT m.* FROM messages m WHERE conversation=? AND ${visibleHistory} AND seq>? AND seq<=? AND id<>?
         ORDER BY seq DESC`,
      )
      .iterate(conversationId, after, through, exclude);
    for (const row of rows) yield message(row);
  }

  messages(
    conversationId: string,
    before = Number.MAX_SAFE_INTEGER,
    limit = 100,
  ): Message[] {
    return this.db
      .prepare(
        `SELECT * FROM messages WHERE conversation=? AND seq<? ORDER BY seq DESC LIMIT ?`,
      )
      .all(conversationId, before, limit)
      .map(message)
      .reverse();
  }

  search(
    q: string,
    conversationId?: string,
    limit = 40,
    view: "owner" | "assistant" = "owner",
  ): Message[] {
    if (!q.trim()) return [];
    const long = [...q].length >= 3;
    return this.db
      .prepare(
        `SELECT m.* FROM messages m ${
          long ? "JOIN history h ON h.rowid=m.rowid WHERE history MATCH ?" : "WHERE instr(lower(m.text),lower(?))>0"
        } ${conversationId ? "AND m.conversation=?" : ""} ${
          view === "assistant" ? `AND ${visibleHistory}` : ""
        } ORDER BY m.created DESC LIMIT ?`,
      )
      .all(
        long ? '"' + q.replaceAll('"', '""') + '"' : q,
        ...(conversationId ? [conversationId] : []),
        limit,
      )
      .map(message);
  }

  add(
    conversationId: string,
    role: Message["role"],
    text: string,
    meta: Record<string, unknown> = {},
    source = "suo",
    status = "done",
  ): Message {
    return this.tx(() => {
      const conversation = this.need(conversationId, "conversation");
      const seq = (conversation.lastSeq || 0) + 1;
      const now = Date.now();
      const m = {
        id: uid("m"),
        conversationId,
        seq,
        role,
        text,
        source,
        status,
        meta,
        created: now,
      };
      this.db
        .prepare("INSERT INTO messages VALUES(?,?,?,?,?,?,?,?,?)")
        .run(
          m.id,
          conversationId,
          seq,
          role,
          text,
          now,
          source,
          status,
          JSON.stringify(meta),
        );
      this.patch(conversationId, {
        lastSeq: seq,
        preview: text.slice(0, 96),
        activity: now,
        ...(role === "user" && !conversation.named && conversationId !== "main"
          ? {
              title: text.slice(0, 24) || "附件",
              named: true,
              titleSource: m.id,
            }
          : {}),
      });
      this.emit("message." + status, conversationId, m.id);
      return m;
    });
  }

  updateMessage(
    id: string,
    status: string,
    meta: Record<string, unknown> = {},
    text?: string,
  ): Message {
    const m = this.msg(id);
    this.db
      .prepare("UPDATE messages SET status=?,meta=?,text=? WHERE id=?")
      .run(status, JSON.stringify({ ...m.meta, ...meta }), text ?? m.text, id);
    this.emit("message." + status, m.conversationId, id);
    return this.msg(id);
  }

  queue(status = "queued"): Message[] {
    return this.db
      .prepare("SELECT * FROM messages WHERE status=? ORDER BY rowid")
      .all(status)
      .map(message);
  }

  inbox(
    conversationId: string,
    title: string,
    body: string,
    extra: Record<string, unknown> = {},
  ): Item {
    return this.put("inbox", {
      title,
      body,
      conversationId,
      read: false,
      ...extra,
    });
  }

  close(): void {
    this.db.close();
  }
}
