import type { Item } from "../contracts/index.ts";
import type { Store } from "../storage/index.ts";
import { entries, type Definition } from "./root.ts";

export const ruleCooldownId = (rule: Item, chat: string) =>
  `cooldown_${rule.id}_${chat}`;
const treeCooldownId = (chat: string) => "tree_cooldown_" + chat;
function saved(s: Store, id: string, version: number): Record<string, number> {
  const row = s.get(id);
  return row?.version === version ? row.values : {};
}
export function liveCooldowns(
  s: Store,
  tree: Definition,
  chat: string,
  phase: string,
  on: string,
) {
  const values = { ...saved(s, treeCooldownId(chat), tree.revision) };
  for (const { id, rule } of entries(tree)) {
    if (!rule || rule.spec.phase !== phase || rule.spec.on !== on) continue;
    for (const [path, until] of Object.entries(
      saved(s, ruleCooldownId(rule, chat), rule.version),
    ))
      values[id + path.slice(4)] = until;
  }
  return values;
}
export function saveTreeCooldowns(
  s: Store,
  chat: string,
  version: number,
  updates: Record<string, number>,
) {
  if (!Object.keys(updates).length || s.get("bot_tree")?.version !== version)
    return;
  const id = treeCooldownId(chat);
  s.put(
    "treeCooldown",
    { chat, version, values: { ...saved(s, id, version), ...updates } },
    id,
  );
}
export function saveRuleCooldowns(
  s: Store,
  chat: string,
  rule: Item,
  updates: Record<string, number>,
) {
  if (!Object.keys(updates).length) return;
  const id = ruleCooldownId(rule, chat);
  const { version } = rule;
  s.put(
    "ruleCooldown",
    { chat, version, values: { ...saved(s, id, version), ...updates } },
    id,
  );
}
