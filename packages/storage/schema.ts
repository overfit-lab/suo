import type { DatabaseSync } from "node:sqlite";

export const EVENTS_RETENTION_LIMIT = 5_000;
export const DECISIONS_PER_BUCKET_LIMIT = 200;

export function installSchema(db: DatabaseSync): void {
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA synchronous=NORMAL;
    PRAGMA busy_timeout=4000;
    PRAGMA foreign_keys=ON;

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
    CREATE INDEX IF NOT EXISTS item_run ON items(conversation,kind,json_extract(payload,'$.runId')) WHERE kind IN ('operation','native_step');
    CREATE INDEX IF NOT EXISTS item_task ON items(conversation,kind,json_extract(payload,'$.taskId')) WHERE kind IN ('run','attempt','operation');
    CREATE INDEX IF NOT EXISTS item_skill ON items(kind,json_extract(payload,'$.skill'),updated DESC) WHERE kind IN ('skillRun','skillTest');
    CREATE INDEX IF NOT EXISTS notice_time ON items(json_extract(payload,'$.created') DESC,id DESC) WHERE kind='inbox';

    CREATE TABLE IF NOT EXISTS usage_records(
      id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL UNIQUE,
      conversation TEXT NOT NULL,
      lane TEXT NOT NULL,
      created INTEGER NOT NULL,
      updated INTEGER NOT NULL,
      requests INTEGER NOT NULL DEFAULT 0,
      tools INTEGER NOT NULL DEFAULT 0,
      summary_requests INTEGER NOT NULL DEFAULT 0,
      compactions INTEGER NOT NULL DEFAULT 0,
      input_tokens INTEGER NOT NULL DEFAULT 0,
      output_tokens INTEGER NOT NULL DEFAULT 0,
      cache_read INTEGER NOT NULL DEFAULT 0,
      cache_write INTEGER NOT NULL DEFAULT 0,
      cost REAL NOT NULL DEFAULT 0,
      reported INTEGER NOT NULL DEFAULT 0,
      context_tokens INTEGER,
      context_window INTEGER
    );
    CREATE INDEX IF NOT EXISTS usage_records_lane_time ON usage_records(lane, created);
    CREATE INDEX IF NOT EXISTS usage_records_conv_run ON usage_records(conversation, run_id);

    CREATE TABLE IF NOT EXISTS tree_traces(
      id TEXT PRIMARY KEY,
      conversation TEXT NOT NULL,
      phase TEXT NOT NULL,
      tree_revision INTEGER NOT NULL,
      updated INTEGER NOT NULL,
      payload TEXT NOT NULL CHECK(json_valid(payload))
    );

    CREATE TABLE IF NOT EXISTS tree_activity(
      leaf TEXT PRIMARY KEY,
      owner TEXT NOT NULL,
      uses INTEGER NOT NULL,
      done INTEGER NOT NULL,
      failed INTEGER NOT NULL,
      last INTEGER NOT NULL
    ) WITHOUT ROWID;

    CREATE TABLE IF NOT EXISTS feed_seen(
      feed_id TEXT PRIMARY KEY,
      updated INTEGER NOT NULL,
      ids_json TEXT NOT NULL CHECK(json_valid(ids_json))
    );

    CREATE TABLE IF NOT EXISTS decisions(
      id TEXT PRIMARY KEY,
      conversation TEXT NOT NULL,
      title TEXT NOT NULL,
      phase TEXT NOT NULL,
      status TEXT NOT NULL,
      event_id TEXT NOT NULL,
      updated INTEGER NOT NULL,
      payload TEXT NOT NULL CHECK(json_valid(payload))
    );
    CREATE INDEX IF NOT EXISTS decisions_lookup ON decisions(conversation,title,phase,updated DESC);
    CREATE INDEX IF NOT EXISTS decisions_status ON decisions(status);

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

    CREATE TABLE IF NOT EXISTS tree_versions(
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      sha TEXT NOT NULL UNIQUE,
      created INTEGER NOT NULL,
      operation TEXT NOT NULL,
      target TEXT NOT NULL,
      target_id TEXT NOT NULL,
      tree_json TEXT NOT NULL CHECK(json_valid(tree_json)),
      rules_json TEXT NOT NULL CHECK(json_valid(rules_json)),
      diff_text TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS tree_versions_sha ON tree_versions(sha);

    CREATE TABLE IF NOT EXISTS memory_entries(
      id TEXT PRIMARY KEY,
      file TEXT NOT NULL UNIQUE,
      stamp TEXT NOT NULL,
      meta_json TEXT NOT NULL CHECK(json_valid(meta_json))
    );
    CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(
      id UNINDEXED,
      stamp UNINDEXED,
      key,
      body,
      cjk
    );
  `);
}

export function pruneEvents(
  db: DatabaseSync,
  keep = EVENTS_RETENTION_LIMIT,
): void {
  const cutoff = db
    .prepare(
      "SELECT id FROM events ORDER BY id DESC LIMIT 1 OFFSET ?",
    )
    .get(keep) as { id?: number } | undefined;
  if (cutoff?.id !== undefined) {
    db.prepare("DELETE FROM events WHERE id <= ?").run(cutoff.id);
  }
}

export function pruneDecisionBucket(
  db: DatabaseSync,
  conversation: string,
  title: string,
  phase: string,
  keep = DECISIONS_PER_BUCKET_LIMIT,
): void {
  db.prepare(
    `DELETE FROM decisions
     WHERE conversation=? AND title=? AND phase=?
       AND id NOT IN (
         SELECT id FROM decisions
         WHERE conversation=? AND title=? AND phase=?
         ORDER BY updated DESC, rowid DESC
         LIMIT ?
       )`,
  ).run(conversation, title, phase, conversation, title, phase, keep);
}
