import { DatabaseSync } from "node:sqlite";
import { existsSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { uid } from "../storage/index.ts";
import { type Entry, Files } from "./files.ts";

const schema = `CREATE VIRTUAL TABLE IF NOT EXISTS entries USING fts5(id UNINDEXED, stamp UNINDEXED, key, body, cjk)`;
const columns = ["id", "stamp", "key", "body", "cjk"];

function bigrams(text: string) {
  return (
    text.match(/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]+/gu) || []
  ).flatMap((run) =>
    run.length === 1
      ? [run]
      : Array.from({ length: run.length - 1 }, (_, i) => run.slice(i, i + 2)),
  );
}

function expression(query: string) {
  const words = [
    ...new Set(query.toLowerCase().match(/[a-z0-9_]+/g) || []),
  ].slice(0, 16);
  return [
    ...words.map((w) => `"${w}"${w.length >= 2 ? "*" : ""}`),
    ...[...new Set(bigrams(query))].slice(0, 32).map((w) => `"${w}"`),
  ].join(" OR ");
}

export function tokens(text: string) {
  return new Set([
    ...(text.toLowerCase().match(/[a-z0-9_]+/g) || []),
    ...bigrams(text),
  ]);
}

function ordering(left: Entry, right: Entry) {
  return (
    Number(!!right.pinned) - Number(!!left.pinned) ||
    right.updated - left.updated
  );
}

export function orderMemory(rows: Entry[]) {
  return [...rows].sort(ordering);
}

function rank(
  visible: Entry[],
  query: string,
  read: (row: Entry) => string,
  bm25: Map<string, number>,
) {
  const needle = query.toLowerCase(),
    terms = tokens(needle);
  function overlap(text: string) {
    const haystack = tokens(text);
    return [...terms].filter((t) => haystack.has(t)).length / (terms.size || 1);
  }
  return visible
    .map((row) => {
      const key = row.key.toLowerCase(),
        body = read(row).toLowerCase();
      const weight = bm25.get(row.id) || 0;
      const score =
        (key.includes(needle) ? 3 : 0) +
        (body.includes(needle) ? 1.5 : 0) +
        2.5 * overlap(key) +
        1.5 * overlap(body) +
        (2 * weight) / (weight + 1);
      return { row, score: score * (row.archived ? 0.85 : 1) };
    })
    .filter((hit) => hit.score > 0)
    .sort((a, b) => b.score - a.score || ordering(a.row, b.row))
    .map((hit) => hit.row);
}

type IndexProblemKind = "corrupt" | "incompatible" | "unsupported";
type IndexErrorKind = IndexProblemKind | "transient";

class IndexProblem extends Error {
  readonly kind: IndexProblemKind;

  constructor(kind: IndexProblemKind, message: string) {
    super(message);
    this.kind = kind;
  }
}

function sqliteFailure(error: unknown) {
  if (
    !error ||
    typeof error !== "object" ||
    !("code" in error) ||
    error.code !== "ERR_SQLITE_ERROR"
  )
    return;
  const errcode =
    "errcode" in error && typeof error.errcode === "number"
      ? error.errcode
      : undefined;
  const errstr =
    "errstr" in error && typeof error.errstr === "string" ? error.errstr : "";
  const message =
    "message" in error && typeof error.message === "string"
      ? error.message
      : errstr;
  return { errcode, message };
}

function errorCode(error: unknown) {
  return error &&
    typeof error === "object" &&
    "code" in error &&
    typeof error.code === "string"
    ? error.code
    : undefined;
}

const transientCodes = new Set([5, 6, 7, 10, 13, 14]);
const corruptCodes = new Set([11, 26]);

function classify(error: unknown): IndexErrorKind | undefined {
  if (error instanceof IndexProblem) return error.kind;
  const failure = sqliteFailure(error);
  if (!failure) return undefined;
  const code = failure.errcode;
  const message = failure.message;
  if (code !== undefined && transientCodes.has(code)) return "transient";
  if (/database is locked|SQLITE_BUSY|SQLITE_LOCKED/i.test(message))
    return "transient";
  if (
    (code !== undefined && corruptCodes.has(code)) ||
    /database disk image is malformed|file is not a database/i.test(message)
  )
    return "corrupt";
  if (/no such module:\s*fts5/i.test(message)) return "unsupported";
  if (
    /no such table:\s*entries|no such column|has \d+ columns but \d+ values|malformed match/i.test(
      message,
    )
  )
    return "incompatible";
  // An arbitrary SQLite logic error is not proof of corruption; keep the index.
  if (code === undefined || code === 1) return "transient";
  return undefined;
}

function closeQuietly(db: DatabaseSync | undefined) {
  try {
    db?.close();
  } catch {
    // Already closed.
  }
}

function withLock(dir: string, run: () => void) {
  const lock = join(dir, ".fts.lock");
  const deadline = Date.now() + 2000;
  while (true) {
    try {
      writeFileSync(lock, String(process.pid), { flag: "wx" });
      break;
    } catch (error) {
      if (errorCode(error) !== "EEXIST" || Date.now() >= deadline)
        throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    }
  }
  try {
    run();
  } finally {
    rmSync(lock, { force: true });
  }
}

function replaceFile(temp: string, target: string) {
  try {
    renameSync(temp, target);
  } catch (error) {
    if (errorCode(error) !== "EEXIST") throw error;
    rmSync(target, { force: true });
    renameSync(temp, target);
  }
}

export class SearchIndex {
  db?: DatabaseSync;
  private ftsUnavailable = false;

  close() {
    closeQuietly(this.db);
    this.db = undefined;
  }

  private open(files: Files) {
    if (this.db) return this.db;
    const db = new DatabaseSync(join(files.dir, ".fts.sqlite"));
    try {
      db.exec("PRAGMA secure_delete=ON");
      db.exec(schema);
      const found = new Set(
        db
          .prepare("PRAGMA table_info(entries)")
          .all()
          .map((row) => String(row.name)),
      );
      if (!columns.every((name) => found.has(name)))
        throw new IndexProblem(
          "incompatible",
          "Memory search index schema is incompatible",
        );
    } catch (error) {
      closeQuietly(db);
      throw error;
    }
    this.db = db;
    return db;
  }

  private rebuild(files: Files) {
    this.close();
    withLock(files.dir, () => {
      const path = join(files.dir, ".fts.sqlite");
      for (const suffix of ["-wal", "-shm", "-journal"])
        rmSync(path + suffix, { force: true });
      const temp = join(files.dir, `.fts.${uid("rebuild")}.sqlite`);
      let fresh: DatabaseSync | undefined;
      try {
        fresh = new DatabaseSync(temp);
        fresh.exec("PRAGMA secure_delete=ON");
        fresh.exec(schema);
      } finally {
        closeQuietly(fresh);
      }
      try {
        replaceFile(temp, path);
      } finally {
        rmSync(temp, { force: true });
      }
    });
  }

  private memoryRank(
    files: Files,
    visible: Entry[],
    query: string,
    shared: boolean,
  ) {
    return rank(visible, query, (row) => files.text(row, shared), new Map());
  }

  search(files: Files, visible: Entry[], query: string, shared = false) {
    // Public views use only approved outlines and never inspect the private index.
    if (shared || this.ftsUnavailable)
      return this.memoryRank(files, visible, query, shared);
    try {
      return this.lookup(files, visible, query);
    } catch (error) {
      const kind = classify(error);
      if (kind === "transient")
        return this.memoryRank(files, visible, query, shared);
      if (kind === "unsupported") {
        this.ftsUnavailable = true;
        this.close();
        return this.memoryRank(files, visible, query, shared);
      }
      if (kind !== "corrupt" && kind !== "incompatible") throw error;
      try {
        this.rebuild(files);
      } catch (rebuildError) {
        if (classify(rebuildError) === "unsupported")
          this.ftsUnavailable = true;
        this.close();
        return this.memoryRank(files, visible, query, shared);
      }
      try {
        return this.lookup(files, visible, query);
      } catch (retryError) {
        const again = classify(retryError);
        if (again === "transient")
          return this.memoryRank(files, visible, query, shared);
        if (!again) throw retryError;
        if (again === "unsupported") this.ftsUnavailable = true;
        this.close();
        return this.memoryRank(files, visible, query, shared);
      }
    }
  }

  private lookup(files: Files, visible: Entry[], query: string) {
    const db = this.open(files);
    const rows = new Map(
      db
        .prepare("SELECT id, stamp FROM entries")
        .all()
        .map((row) => [String(row.id), row.stamp]),
    );
    const drop = db.prepare("DELETE FROM entries WHERE id=?");
    const insert = db.prepare("INSERT INTO entries VALUES(?,?,?,?,?)");
    db.exec("BEGIN");
    try {
      for (const id of rows.keys())
        if (!files.entries.has(String(id))) drop.run(id);
      for (const row of files.entries.values()) {
        if (rows.get(row.id) === row.stamp) continue;
        drop.run(row.id);
        const body = [files.text(row), row.outline].filter(Boolean).join("\n");
        insert.run(
          row.id,
          row.stamp,
          row.key,
          body,
          bigrams(row.key + " " + body).join(" "),
        );
      }
      db.exec("COMMIT");
    } catch (error) {
      try {
        db.exec("ROLLBACK");
      } catch {
        // The transaction may have been rolled back by SQLite already.
      }
      throw error;
    }
    const expr = expression(query);
    const matches = expr
      ? db
          .prepare(
            "SELECT id, -rank AS weight FROM entries WHERE entries MATCH ?",
          )
          .all(expr)
      : [];
    const scores = new Map(
      matches.map((r) => [String(r.id), Number(r.weight)]),
    );
    const results = db
      .prepare(
        `SELECT id, body FROM entries WHERE instr(lower(key||char(10)||body),lower(?))>0 ${expr ? "OR rowid IN (SELECT rowid FROM entries WHERE entries MATCH ?)" : ""}`,
      )
      .all(query, ...(expr ? [expr] : []));
    const texts = new Map(results.map((r) => [String(r.id), String(r.body)]));
    return rank(
      visible.filter((row) => texts.has(row.id)),
      query,
      (row) => texts.get(row.id)!,
      scores,
    );
  }

  forget(files: Files, id: string) {
    if (this.ftsUnavailable || !existsSync(join(files.dir, ".fts.sqlite")))
      return;
    try {
      this.open(files).prepare("DELETE FROM entries WHERE id=?").run(id);
    } catch (error) {
      const kind = classify(error);
      if (!kind) throw error;
      if (kind === "unsupported") {
        this.ftsUnavailable = true;
        this.close();
        return;
      }
      if (kind === "corrupt" || kind === "incompatible") {
        try {
          this.rebuild(files);
        } catch {
          this.close();
        }
        return;
      }
      // Transient errors leave the record for reconciliation on the next lookup.
    }
  }
}
