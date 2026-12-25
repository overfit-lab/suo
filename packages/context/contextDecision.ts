import { saveRuleCooldowns } from "../autonomy/cooldowns.ts";
import type { ContextHost } from "./types.ts";
import type { Tools } from "../contracts/tools.ts";
import { skillReadiness, skillView } from "../skills/definition.ts";

export function resolveContextDecision(
  work: ContextHost,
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
          .filter((skill) => skillReadiness(skill).listed)
          .slice(0, 10)
          .map((skill) => {
            const view = skillView(skill);
            return {
              id: view.id,
              title: view.title,
              description: String(view.description).slice(0, 80),
              hash: skill.hash,
            };
          })
      : undefined;
  return {
    fields: decision.fields,
    injectMemories,
    extra,
    skills,
  };
}
