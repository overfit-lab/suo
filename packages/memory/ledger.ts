import type { Item } from "../contracts/index.ts";
import type { BehaviorNode } from "../contracts/facts.ts";
import type { Memory } from "./index.ts";

export function ledger(
  memory: Memory,
  conversationId: string,
  rules: Item[],
  now = Date.now(),
) {
  const dangling: string[] = [],
    archived: string[] = [],
    neverTriggered: string[] = [],
    stale: string[] = [],
    frequentUnmounted: string[] = [];
  memory.files.refresh();
  const mounted = new Set<string>();
  function walk(node: BehaviorNode, rule: Item) {
    if (node.type === "inject")
      for (const key of node.memory || []) {
        const r = memory.resolve(conversationId, key, true);
        if (!r) {
          dangling.push(rule.id);
          continue;
        }
        mounted.add(r.id);
        if (r.archived) archived.push(r.address);
        else if (!rule.hits) neverTriggered.push(r.address);
      }
    for (const child of node.children || []) walk(child, rule);
  }
  for (const rule of rules) walk(rule.spec.root, rule);
  for (const entry of memory.files.entries.values()) {
    if (entry.archived || !memory.resolve(conversationId, entry.id)) continue;
    const usage = memory.store.get("use_" + entry.id);
    if (entry.scope === "scoped") {
      if (!mounted.has(entry.id) && usage?.count >= 3)
        frequentUnmounted.push(entry.address);
    } else if (
      now - Math.max(usage?.updated || 0, entry.updated * 1000) >
      30 * 86400000
    )
      stale.push(entry.address);
  }
  return {
    dangling,
    archived,
    neverTriggered,
    stale,
    frequentUnmounted,
    invalidFiles: memory.files.errors.length,
  };
}
