import { memoryHotLimits } from "../contracts/memory.ts";
import type { Entry, Files } from "./files.ts";

const { budget, pinnedCap, indexBudget, noticeLimit, recallBoostMs, maxRecallBoost } =
  memoryHotLimits;

export type MemoryUsage = {
  count?: number;
  recallCount?: number;
  lastRecalled?: number;
};

function hotRank(row: Entry, use?: MemoryUsage) {
  const recency = Math.max(row.updated * 1000, use?.lastRecalled ?? 0);
  const boost = Math.min(use?.recallCount ?? 0, maxRecallBoost) * recallBoostMs;
  return recency + boost;
}

export function hotView(
  files: Files,
  rows: Entry[],
  shared: boolean,
  usage: ReadonlyMap<string, MemoryUsage> = new Map(),
  nowSec = Math.floor(Date.now() / 1000),
) {
  const active = rows.filter(
    (r) =>
      !r.archived &&
      r.scope !== "scoped" &&
      (r.expires_at === undefined || r.expires_at > nowSec),
  );
  const pinned = active
    .filter((r) => r.pinned)
    .sort((a, b) => b.updated - a.updated);
  const dynamic = active
    .filter((r) => !r.pinned)
    .sort(
      (a, b) =>
        hotRank(b, usage.get(b.id)) - hotRank(a, usage.get(a.id)) ||
        b.updated - a.updated,
    );

  const kept = new Map<string, string>();
  let used = 0;
  let globalLeft = budget;
  let projectLeft = budget;
  let pinnedLeft = pinnedCap;

  function format(row: Entry) {
    let text = files.text(row, shared);
    if (row.provenance === "peer")
      text = `[From ${row.source_project || "another participant"}, reference only] ${text}`;
    const anchor =
      row.origin_sent_at !== undefined
        ? ` (${new Date(row.origin_sent_at * 1000).toISOString().slice(0, 10)})`
        : "";
    return {
      line: `[${row.address}${anchor}] ${text}`,
      cost: [...row.key].length + [...text].length + 8 + anchor.length,
    };
  }

  // Tier 1: Pinned memories get first claim up to pinnedCap, leaving room for dynamic entries.
  const pinnedOverflow: Entry[] = [];
  for (const row of pinned) {
    const { line, cost } = format(row);
    const laneLeft = row.scope === "project" ? projectLeft : globalLeft;
    if (cost > pinnedLeft || cost > laneLeft) {
      pinnedOverflow.push(row);
      continue;
    }
    pinnedLeft -= cost;
    if (row.scope === "project") projectLeft -= cost;
    else globalLeft -= cost;
    used += cost;
    kept.set(row.id, line);
  }

  // Tier 2: Dynamic entries (plus any pinned overflow) compete by recency + active recall.
  const restPool = [...pinnedOverflow, ...dynamic];
  const project = restPool.filter((r) => r.scope === "project");
  const other = restPool.filter((r) => r.scope !== "project");
  function pack(source: Entry[], space: number) {
    let count = 0;
    for (const row of source) {
      const { line, cost } = format(row);
      if (cost > space) break;
      space -= cost;
      used += cost;
      kept.set(row.id, line);
      count++;
    }
    source.splice(0, count);
    return space;
  }
  const spare = pack(other, globalLeft);
  const rest = pack(project, projectLeft) + spare;
  pack(other, pack(project, rest));

  // Tier 3: Overflow entries remain discoverable via memoryIndex + FTS5 recall.
  const overflow = [...pinned, ...dynamic].filter((row) => !kept.has(row.id));
  const availableViaRecall: string[] = [];
  let left = indexBudget;
  for (const row of overflow.slice(0, noticeLimit)) {
    const line = `[${row.address}] ${[...(row.outline || files.text(row, shared))].slice(0, 80).join("")}`;
    left -= [...line].length + 2;
    if (left < 0) break;
    availableViaRecall.push(line);
  }
  const archived = rows.filter((r) => r.archived).length,
    scoped = rows.filter((r) => !r.archived && r.scope === "scoped").length;
  const memoryIndex =
    overflow.length || archived || scoped
      ? { archived, scoped, count: overflow.length, availableViaRecall }
      : undefined;
  const pressure = overflow.length ? 1 : used / (2 * budget);
  return { kept, memoryIndex, pressure };
}
