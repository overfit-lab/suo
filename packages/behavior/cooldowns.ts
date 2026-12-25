import type { Store } from "../storage/index.ts";
import {
  ruleCooldownId,
  savedCooldowns,
  saveRuleCooldowns,
} from "../autonomy/cooldowns.ts";
import { entries, type Definition } from "./root.ts";

export { ruleCooldownId, saveRuleCooldowns };

const treeCooldownId = (conversationId: string) =>
  "tree_cooldown_" + conversationId;

export function liveCooldowns(
  s: Store,
  tree: Definition,
  conversationId: string,
  phase: string,
  on: string,
) {
  const values = {
    ...savedCooldowns(s, treeCooldownId(conversationId), tree.revision),
  };
  for (const { id, rule } of entries(tree)) {
    if (!rule || rule.spec.phase !== phase || rule.spec.on !== on) continue;
    for (const [path, until] of Object.entries(
      savedCooldowns(s, ruleCooldownId(rule, conversationId), rule.version),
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
      values: { ...savedCooldowns(s, id, version), ...updates },
    },
    id,
  );
}
