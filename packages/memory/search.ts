import type { Store } from "../storage/index.ts";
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

export class SearchIndex {
  private store?: Store;
  private syncedSignature = "";

  constructor(store?: Store) {
    this.store = store;
  }

  private sync(files: Files) {
    if (!this.store) return;
    const signature = [...files.entries.values()]
      .map((entry) => `${entry.id}:${entry.stamp}`)
      .join("|");
    if (signature === this.syncedSignature) return;
    const db = this.store.db;
    const rows = new Map(
      db
        .prepare("SELECT id, stamp FROM memory_fts")
        .all()
        .map((row) => [String(row.id), String(row.stamp)]),
    );
    const drop = db.prepare("DELETE FROM memory_fts WHERE id=?");
    const insert = db.prepare("INSERT INTO memory_fts VALUES(?,?,?,?,?)");
    this.store.tx(() => {
      for (const id of rows.keys()) {
        if (!files.entries.has(id)) drop.run(id);
      }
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
    });
    this.syncedSignature = signature;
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
    // Public views use only approved outlines and never inspect the private FTS index.
    if (shared || !this.store)
      return this.memoryRank(files, visible, query, shared);
    const expr = expression(query);
    if (!expr) return this.memoryRank(files, visible, query, shared);
    this.sync(files);
    const hits = this.store.db
      .prepare(
        "SELECT id, body, -rank AS weight FROM memory_fts WHERE memory_fts MATCH ?",
      )
      .all(expr) as Array<{ id: string; body: string; weight: number }>;
    if (!hits.length) return this.memoryRank(files, visible, query, shared);
    const scores = new Map<string, number>();
    const texts = new Map<string, string>();
    for (const hit of hits) {
      scores.set(String(hit.id), Number(hit.weight));
      texts.set(String(hit.id), String(hit.body));
    }
    return rank(
      visible.filter((row) => texts.has(row.id)),
      query,
      (row) => texts.get(row.id)!,
      scores,
    );
  }

  forget(_files: Files, id: string) {
    if (!this.store) return;
    this.store.db.prepare("DELETE FROM memory_fts WHERE id=?").run(id);
    this.syncedSignature = "";
  }
}
