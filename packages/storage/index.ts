import { DatabaseSync } from "node:sqlite";
import { randomUUID, createHash } from "node:crypto";
import { join } from "node:path";
import { mkdirSync, chmodSync } from "node:fs";
import { EventEmitter } from "node:events";
import type { Message, Item } from "../contracts/index.ts";
export const uid = (p = "r") =>
  p + "_" + randomUUID().replaceAll("-", "").slice(0, 20);
export const digest = (o: unknown) =>
  createHash("sha256")
    .update(typeof o === "string" || Buffer.isBuffer(o) ? o : JSON.stringify(o))
    .digest("hex");
export class Problem extends Error {
  statusCode: number;
  constructor(message: string, status = 400) {
    super(message);
    this.statusCode = status;
  }
}
export function ensure(v: unknown, message: string, status = 400): asserts v {
  if (!v) throw new Problem(message, status);
}
function parse(row: any): Item | undefined {
  return row ? JSON.parse(row.payload) : undefined;
}
function message(row: any): Message {
  return { ...row, meta: JSON.parse(row.meta) };
}
export class Store {
  db: DatabaseSync;
  events = new EventEmitter();
  home: string;
  pending: any[] | null = null;
  constructor(home: string) {
    this.home = home;
    mkdirSync(home, { recursive: true, mode: 0o700 });
    mkdirSync(join(home, "artifacts"), { recursive: true, mode: 0o700 });
    const file = join(home, "suo.sqlite");
    this.db = new DatabaseSync(file);
    chmodSync(file, 0o600);
    this.events.setMaxListeners(0);
    this.db
      .exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=4000;
 CREATE TABLE IF NOT EXISTS items(id TEXT PRIMARY KEY,kind TEXT NOT NULL,chat TEXT NOT NULL,updated INTEGER NOT NULL,payload TEXT NOT NULL CHECK(json_valid(payload)));
 CREATE INDEX IF NOT EXISTS item_kind ON items(kind,updated DESC);CREATE INDEX IF NOT EXISTS item_chat ON items(kind,chat,updated DESC);
 CREATE INDEX IF NOT EXISTS item_status ON items(kind,json_extract(payload,'$.status'),chat);
 CREATE INDEX IF NOT EXISTS due_items ON items(kind,json_extract(payload,'$.status'),json_extract(payload,'$.at'));
 CREATE INDEX IF NOT EXISTS decisions ON items(chat,json_extract(payload,'$.title'),json_extract(payload,'$.phase'),updated DESC) WHERE kind='decision';
 CREATE INDEX IF NOT EXISTS usage_time ON items(json_extract(payload,'$.lane'),json_extract(payload,'$.created')) WHERE kind='usage';
 CREATE TABLE IF NOT EXISTS messages(id TEXT PRIMARY KEY,chat TEXT,seq INTEGER,role TEXT,text TEXT,created INTEGER,source TEXT,status TEXT,meta TEXT,UNIQUE(chat,seq));
 CREATE INDEX IF NOT EXISTS queue ON messages(status,created);
 CREATE INDEX IF NOT EXISTS topic_history ON messages(chat,json_extract(meta,'$.topic'),seq DESC) WHERE status='done' AND coalesce(json_extract(meta,'$.suppressed'),0)=0;
 CREATE VIRTUAL TABLE IF NOT EXISTS history USING fts5(text,tokenize='trigram');
 CREATE TRIGGER IF NOT EXISTS ins AFTER INSERT ON messages BEGIN INSERT INTO history(rowid,text) VALUES(new.rowid,new.text); END;
 CREATE TRIGGER IF NOT EXISTS del AFTER DELETE ON messages BEGIN DELETE FROM history WHERE rowid=old.rowid; END;
 CREATE TRIGGER IF NOT EXISTS upd AFTER UPDATE OF text ON messages BEGIN UPDATE history SET text=new.text WHERE rowid=old.rowid; END;
 CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY AUTOINCREMENT,at INTEGER,type TEXT,chat TEXT,ref TEXT);
 CREATE TABLE IF NOT EXISTS requests(key TEXT PRIMARY KEY,hash TEXT,response TEXT,at INTEGER);`);
    if (Number(this.db.prepare("PRAGMA user_version").get()?.user_version) < 2)
      this.tx(() => {
        const fallback = this.get("preferences")?.values["agent.default"];
        for (const chat of this.all("chat")) {
          if (!(chat.backend || fallback)?.startsWith("pi/")) continue;
          if (chat.permission === "read-only" || chat.permission === "standard")
            this.patch(chat.id, {
              permission: chat.permission === "read-only" ? "plan" : "ask",
              agentRevision: (chat.agentRevision ?? 0) + 1,
            });
        }
        this.db.exec("PRAGMA user_version=2");
      });
    if (!this.get("main"))
      this.put(
        "chat",
        { title: "主对话", type: "main", focusRevision: 0 },
        "main",
      );
    if (!this.get("preferences"))
      this.put(
        "settings",
        {
          values: {
            timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
            "agent.default": "",
            "search.provider": "auto",
            "web.fetch": "on",
            "web.browser": "on",
            "learning.mode": "on",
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
      const past = this.db
        .prepare("SELECT * FROM requests WHERE key=?")
        .get(key);
      if (past) {
        ensure(hash === past.hash, "同一个请求编号对应的内容不同", 409);
        return JSON.parse(String(past.response));
      }
      const result = f();
      this.db
        .prepare("INSERT INTO requests VALUES(?,?,?,?)")
        .run(key, hash, JSON.stringify(result), Date.now());
      return result;
    });
  }
  get(id: string) {
    return parse(
      this.db.prepare("SELECT payload FROM items WHERE id=?").get(id),
    );
  }
  need(id: string, kind?: string) {
    const row = this.get(id);
    ensure(row && (!kind || kind === row.kind), "未找到记录或已被删除", 404);
    return row;
  }
  byStatus(kind: string, status: string, chat?: string, due?: number): Item[] {
    return this.db
      .prepare(
        `SELECT payload FROM items WHERE kind=? AND json_extract(payload,'$.status')=? ${chat ? "AND chat=?" : ""} ${due === undefined ? "" : "AND json_extract(payload,'$.at')<=?"} ORDER BY updated ASC,rowid ASC`,
      )
      .all(
        kind,
        status,
        ...(chat ? [chat] : []),
        ...(due === undefined ? [] : [due]),
      )
      .map((r) => parse(r)!);
  }
  decisions(chat: string, event: string, phase: string) {
    return this.db
      .prepare(
        `SELECT payload FROM items WHERE kind='decision' AND chat=? AND json_extract(payload,'$.title')=? AND json_extract(payload,'$.phase')=? ORDER BY updated DESC,rowid DESC LIMIT 200`,
      )
      .all(chat, event, phase)
      .map((row) => parse(row)!)
      .reverse();
  }
  all(kind: string, chat?: string, limit = -1): Item[] {
    const rows =
      chat === undefined
        ? this.db
            .prepare(
              "SELECT payload FROM items WHERE kind=? ORDER BY updated DESC LIMIT ?",
            )
            .all(kind, limit)
        : this.db
            .prepare(
              "SELECT payload FROM items WHERE kind=? AND chat=? ORDER BY updated DESC LIMIT ?",
            )
            .all(kind, chat, limit);
    return rows.map((r) => parse(r)!);
  }
  put(
    kind: string,
    patch: Record<string, any>,
    id = uid(kind),
    rev?: number,
  ): Item {
    const old = this.get(id);
    ensure(!old || kind === old.kind, "对象类型不匹配", 409);
    ensure(
      rev === undefined || rev === old?.revision,
      "记录已更新，请刷新后再试",
      409,
    );
    const now = Date.now();
    const row = {
      title: "",
      chat: "",
      ...old,
      ...patch,
      id,
      kind,
      created: old?.created ?? now,
      updated: now,
      revision: (old?.revision ?? 0) + 1,
    } as Item;
    this.db
      .prepare("INSERT OR REPLACE INTO items VALUES(?,?,?,?,?)")
      .run(row.id, kind, row.chat, now, JSON.stringify(row));
    this.emit(
      kind + (old ? ".updated" : ".created"),
      kind === "chat" ? id : row.chat,
      id,
    );
    return row;
  }
  patch(id: string, changes: Record<string, any>, rev?: number) {
    const item = this.need(id);
    return this.put(item.kind, changes, id, rev);
  }
  del(id: string) {
    const r = this.need(id);
    this.db.prepare("DELETE FROM items WHERE id=?").run(id);
    this.emit(r.kind + ".deleted", r.chat, id);
  }
  prefs(): Record<string, string> {
    return this.need("preferences").values;
  }
  emit(type: string, chat: string, ref: string) {
    const at = Date.now();
    const id = Number(
      this.db
        .prepare("INSERT INTO events(at,type,chat,ref) VALUES(?,?,?,?)")
        .run(at, type, chat, ref).lastInsertRowid,
    );
    const event = { id, type, chat, ref, at };
    if (this.pending) this.pending.push(event);
    else this.events.emit("event", event);
  }
  cursor() {
    return Number(
      this.db.prepare("SELECT IFNULL(max(id),0) n FROM events").get()!.n,
    );
  }
  findMessage(id: string) {
    const row = this.db.prepare("SELECT * FROM messages WHERE id=?").get(id);
    return row ? message(row) : undefined;
  }
  // Keep execution records for audit, but only surface runs on this conversation's current timeline.
  currentRuns(limit: number, chat?: string) {
    return this.db
      .prepare(
        `SELECT r.payload FROM items r
      JOIN messages m ON m.id=json_extract(r.payload,'$.messageId')
      WHERE r.kind='run' ${chat ? "AND r.chat=?" : ""}
      ORDER BY r.updated DESC LIMIT ?`,
      )
      .all(...(chat ? [chat] : []), limit)
      .map((row) => parse(row)!);
  }
  msg(id: string) {
    const row = this.findMessage(id);
    ensure(row, "消息不存在", 404);
    return row;
  }
  *history(
    chat: string,
    topic: string | undefined,
    exclude: string,
    after: number,
    through = Number.MAX_SAFE_INTEGER,
  ) {
    const rows = this.db
      .prepare(
        `SELECT * FROM messages WHERE chat=? AND status='done' AND seq>? AND seq<=? AND id<>?
      AND json_extract(meta,'$.topic') IS ? AND coalesce(json_extract(meta,'$.suppressed'),0)=0
      ORDER BY seq DESC`,
      )
      .iterate(chat, after, through, exclude, topic ?? null);
    for (const row of rows) yield message(row);
  }
  meetings(start: number, end: number) {
    return this.db
      .prepare(
        `SELECT payload FROM items WHERE kind='schedule' AND json_extract(payload,'$.meeting')=1 AND json_extract(payload,'$.status') IN ('active','done') AND json_extract(payload,'$.at') BETWEEN ? AND ?`,
      )
      .all(start, end)
      .map((row) => parse(row)!);
  }
  messages(
    chat: string,
    before = Number.MAX_SAFE_INTEGER,
    limit = 100,
    topic?: string,
  ) {
    return this.db
      .prepare(
        `SELECT * FROM messages WHERE chat=? AND seq<? ${topic ? "AND json_extract(meta,'$.topic')=?" : ""} ORDER BY seq DESC LIMIT ?`,
      )
      .all(chat, before, ...(topic ? [topic] : []), limit)
      .map(message)
      .reverse();
  }
  search(q: string, chat?: string, limit = 40) {
    if (!q.trim()) return [];
    const long = [...q].length >= 3;
    return this.db
      .prepare(
        `SELECT m.* FROM messages m ${long ? "JOIN history h ON h.rowid=m.rowid WHERE history MATCH ?" : "WHERE instr(lower(m.text),lower(?))>0"} ${chat ? "AND m.chat=?" : ""} ORDER BY m.created DESC LIMIT ?`,
      )
      .all(
        long ? '"' + q.replaceAll('"', '""') + '"' : q,
        ...(chat ? [chat] : []),
        limit,
      )
      .map(message);
  }
  add(
    chat: string,
    role: Message["role"],
    text: string,
    meta: Record<string, any> = {},
    source = "suo",
    status = "done",
  ): Message {
    return this.tx(() => {
      const c = this.need(chat, "chat");
      const seq = (c.lastSeq || 0) + 1;
      const m = {
        id: uid("m"),
        chat,
        seq,
        role,
        text,
        source,
        status,
        meta,
        created: Date.now(),
      };
      this.db
        .prepare("INSERT INTO messages VALUES(?,?,?,?,?,?,?,?,?)")
        .run(
          m.id,
          chat,
          seq,
          role,
          text,
          m.created,
          source,
          status,
          JSON.stringify(meta),
        );
      this.patch(chat, {
        lastSeq: seq,
        preview: text.slice(0, 96),
        activity: m.created,
        ...(role === "user" && !c.named && chat !== "main"
          ? {
              title: text.slice(0, 24) || "附件",
              named: true,
              titleSource: m.id,
            }
          : {}),
      });
      this.emit("message." + status, chat, m.id);
      return m;
    });
  }
  updateMessage(
    id: string,
    status: string,
    meta: Record<string, any> = {},
    text?: string,
  ) {
    const m = this.msg(id);
    this.db
      .prepare("UPDATE messages SET status=?,meta=?,text=? WHERE id=?")
      .run(status, JSON.stringify({ ...m.meta, ...meta }), text ?? m.text, id);
    this.emit("message." + status, m.chat, id);
    return this.msg(id);
  }
  queue(status = "queued") {
    return this.db
      .prepare("SELECT * FROM messages WHERE status=? ORDER BY rowid")
      .all(status)
      .map(message);
  }
  inbox(
    chat: string,
    title: string,
    body: string,
    extra: Record<string, any> = {},
  ) {
    return this.put("inbox", { title, body, chat, read: false, ...extra });
  }
  close() {
    this.db.close();
  }
}
