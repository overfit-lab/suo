import type { Item } from "../contracts/index.ts";
import type { Store } from "../storage/index.ts";

export const ruleCooldownId = (rule: Item, conversationId: string) =>
  `cooldown_${rule.id}_${conversationId}`;

export function savedCooldowns(
  s: Store,
  id: string,
  version: number,
): Record<string, number> {
  const row = s.get(id);
  return row?.version === version ? row.values : {};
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
      values: { ...savedCooldowns(s, id, version), ...updates },
    },
    id,
  );
}
