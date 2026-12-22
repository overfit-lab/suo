import type { Item } from "../contracts/index.ts";
import type { Store } from "../storage/index.ts";
import { entries, type Definition } from "./root.ts";

export const ruleCooldownId = (rule: Item, conversationId: string) =>
  `cooldown_${rule.id}_${conversationId}`;
const treeCooldownId = (conversationId: string) =>
  "tree_cooldown_" + conversationId;
function saved(s: Store, id: string, version: number): Record<string, number> {
  const row = s.get(id);
  return row?.version === version ? row.values : {};
}
export function liveCooldowns(
  s: Store,
  tree: Definition,
  conversationId: string,
  phase: string,
  on: string,
) {
  const values = { ...saved(s, treeCooldownId(conversationId), tree.revision) };
  for (const { id, rule } of entries(tree)) {
    if (!rule || rule.spec.phase !== phase || rule.spec.on !== on) continue;
    for (const [path, until] of Object.entries(
      saved(s, ruleCooldownId(rule, conversationId), rule.version),
    ))
      values[id + path.slice(4)] = until;
  }
  return values;
}
export function saveTreeCooldowns(
  s: Store,
  conversationId: string,
  version: number,
  updates: Record<string, number>,
) {
  if (!Object.keys(updates).length || s.get("bot_tree")?.version !== version)
    return;
  const id = treeCooldownId(conversationId);
  s.put(
    "treeCooldown",
    {
      conversationId,
      version,
      values: { ...saved(s, id, version), ...updates },
    },
    id,
  );
}
export function saveRuleCooldowns(
  s: Store,
  conversationId: string,
  rule: Item,
  updates: Record<string, number>,
) {
  if (!Object.keys(updates).length) return;
  const id = ruleCooldownId(rule, conversationId);
  const { version } = rule;
  s.put(
    "ruleCooldown",
    {
      conversationId,
      version,
      values: { ...saved(s, id, version), ...updates },
    },
    id,
  );
}
