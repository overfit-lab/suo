import { saveRuleCooldowns } from "../behavior/cooldowns.ts";
import type { Life } from "../core/life.ts";
import type { Tools } from "../tools/index.ts";
import { activeVersion } from "../skills/definition.ts";

export function resolveContextDecision(
  work: Life,
  conversationId: string,
  facts: Record<string, unknown>,
  tools: Tools,
) {
  const s = work.s;
  const decision = work.tree.decide("context", "message", conversationId, facts);
  for (const { rule, result } of decision.selected) {
    saveRuleCooldowns(s, conversationId, rule, result.touched);
    s.patchQuiet(rule.id, { hits: (rule.hits || 0) + 1, lastHit: Date.now() });
  }
  const injectActions = decision.actions.filter(
    (node) => node.type === "inject",
  );
  const injectMemories = injectActions.flatMap((node) => node.memory || []);
  const extra = injectActions
    .map((node) => node.text)
    .filter((text): text is string => !!text);
  const skills =
    decision.fields.includes("skills") &&
    tools.skill_run &&
    !tools.skill_run.external
      ? s
          .all("skill")
          .filter(
            (skill) =>
              skill.enabled &&
              !!activeVersion(skill) &&
              (skill.status === "provisional" ||
                skill.status === "effective"),
          )
          .slice(-10)
          .map(({ id, title, description, hash }) => ({
            id,
            title,
            description: String(description).slice(0, 80),
            hash,
          }))
      : undefined;
  return {
    fields: decision.fields,
    injectMemories,
    extra,
    skills,
  };
}
