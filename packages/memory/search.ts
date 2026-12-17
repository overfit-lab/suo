import { DatabaseSync } from "node:sqlite";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { type Entry, Files } from "./files.ts";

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
function tokens(text: string) {
  return new Set([
    ...(text.toLowerCase().match(/[a-z0-9_]+/g) || []),
    ...bigrams(text),
  ]);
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
    .sort((a, b) => b.score - a.score || b.row.updated - a.row.updated)
    .map((hit) => hit.row);
}
export class SearchIndex {
  db?: DatabaseSync;
  private open(files: Files) {
    if (this.db) return this.db;
    const db = (this.db = new DatabaseSync(join(files.dir, ".fts.sqlite")));
    db.exec("PRAGMA secure_delete=ON");
    db.exec(
      `CREATE VIRTUAL TABLE IF NOT EXISTS entries USING fts5(id UNINDEXED, stamp UNINDEXED, key, body, cjk)`,
    );
    return db;
  }
  search(files: Files, visible: Entry[], query: string, shared = false) {
    // Public views use only approved outlines and never inspect the private index.
    if (!shared) {
      try {
        return this.lookup(files, visible, query);
      } catch (e) {
        if ((e as { code?: string }).code !== "ERR_SQLITE_ERROR") throw e;
        this.db?.close();
        this.db = undefined;
        rmSync(join(files.dir, ".fts.sqlite"), { force: true });
      }
    }
    return rank(visible, query, (row) => files.text(row, shared), new Map());
  }
  private lookup(files: Files, visible: Entry[], query: string) {
    const db = this.open(files);
    const rows = new Map(
      db
        .prepare("SELECT id, stamp FROM entries")
        .all()
        .map((row) => [row.id, row.stamp]),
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
        if (row.status === "proposed") continue;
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
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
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
    if (existsSync(join(files.dir, ".fts.sqlite")))
      this.open(files).prepare("DELETE FROM entries WHERE id=?").run(id);
  }
}
