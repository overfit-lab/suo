// The Harness memory_context uses newest-first prefix packing and lends
// remaining space to project entries first. Explicit references are separate.
import type { Entry, Files } from "./files.ts";
const budget = 2000;
const indexBudget = 1000;
const noticeLimit = 8;
export function hotView(files: Files, rows: Entry[], shared: boolean) {
  const active = rows.filter((r) => !r.archived && r.scope !== "scoped");
  const project = active.filter((r) => r.scope === "project");
  const other = active.filter((r) => r.scope !== "project");
  const kept = new Map<string, string>();
  let used = 0;
  function pack(source: Entry[], space: number) {
    let count = 0;
    for (const row of source) {
      let text = files.text(row, shared);
      if (row.provenance === "peer")
        text = `[From ${row.source_project || "another participant"}, reference only] ${text}`;
      const cost = [...row.key].length + [...text].length + 8;
      if (cost > space) break;
      space -= cost;
      used += cost;
      kept.set(row.id, `[${row.address}] ${text}`);
      count++;
    }
    source.splice(0, count);
    return space;
  }
  const spare = pack(other, budget);
  const rest = pack(project, budget) + spare;
  pack(other, pack(project, rest));
  const overflow = active.filter((row) => !kept.has(row.id));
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
