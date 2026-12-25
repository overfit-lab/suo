import type { LeafStats } from "../../../../packages/behavior/activity.ts";
type CountedNode = {
  type: string;
  stats?: LeafStats;
  children?: CountedNode[];
  subtree?: { total: number; uses: number };
};

export function activityText(stats?: LeafStats, condition = false) {
  const uses = stats?.uses ?? 0;
  if (condition)
    return `判断 ${uses} 次${uses ? ` · 通过 ${stats!.done} 次` : ""}`;
  if (!stats || !(stats.done || stats.failed)) return `触发 ${uses} 次`;
  return `触发 ${uses} 次 · 成功 ${stats.done} · 失败 ${stats.failed}`;
}

export function summarizeTree(node: CountedNode) {
  let total = 1;
  let uses = node.type === "condition" ? 0 : (node.stats?.uses ?? 0);
  for (const child of node.children ?? []) {
    const summary = summarizeTree(child);
    total += summary.total;
    uses += summary.uses;
  }
  if (node.children) node.subtree = { total, uses };
  return { total, uses };
}
