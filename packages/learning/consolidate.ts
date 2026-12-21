import { setRuleState } from "../behavior/versions.ts";
import type { Evidence } from "../skills/evidence.ts";
import { auditSkills } from "../behavior/skillNodes.ts";
import type { Node } from "../behavior/evaluator.ts";
import type { Item } from "../contracts/index.ts";
import type { Life } from "../core/life.ts";
import { digest } from "../storage/index.ts";
import { type Outcomes, permitted } from "./review.ts";

function references(node: Node, ids: Set<string>) {
  if (node.type === "inject") for (const id of node.memory ?? []) ids.add(id);
  for (const child of node.children ?? []) references(child, ids);
}

function shape(node: Node): unknown {
  const { leafId, label, children, ...rest } = node;
  return { ...rest, children: children?.map(shape) };
}

export function consolidate(
  work: Life,
  chat: string,
  memories: Item[],
  result: Outcomes,
  stats: Evidence,
) {
  const { s } = work;
  const apply = s.prefs()["learning.mode"] === "on";
  const referenced = new Set<string>();
  const rules = s.all("rule");
  const seenRules = new Set<string>();
  // Owner rules take precedence even if a matching proposal came first.
  for (const rule of rules.sort(
    (a, b) =>
      Number(a.origin === "agent") - Number(b.origin === "agent") ||
      a.created - b.created,
  )) {
    const { root, phase, on, scope } = rule.spec;
    references(root, referenced);
    if (!work.tree.visible(rule, chat)) continue;
    if (!rule.enabled || phase !== "context") continue;
    const key = digest([scope, on, shape(root)]);
    if (
      seenRules.has(key) &&
      rule.origin === "agent" &&
      scope.conversationId === chat
    ) {
      result.duplicates.push(rule.id);
      if (apply && permitted(work, chat, "tree_evolve", { id: rule.id })) {
        setRuleState(s, rule, false, {
          disabledReason: "An identical context rule already exists",
        });
        result.disabled.push(rule.id);
      }
    }
    seenRules.add(key);
  }
  const seen = new Set<string>();
  for (const row of memories) {
    if (row.status !== "confirmed") continue;
    const entry = work.memory.files.entries.get(row.id);
    if (
      !entry ||
      entry.sealed_payload ||
      entry.outline ||
      entry.provenance === "peer"
    )
      continue;
    const key = digest([
      row.scope,
      row.project,
      row.chat,
      entry.visibility,
      row.title,
    ]);
    if (seen.has(key)) {
      result.duplicates.push(row.id);
      if (
        apply &&
        !referenced.has(row.id) &&
        !referenced.has(row.address) &&
        permitted(work, chat, "memory_archive", { id: row.id })
      ) {
        work.memory.change(chat, "archive", {
          id: row.id,
          expectedRevision: row.revision,
        });
        result.archived.push(row.id);
      }
    }
    seen.add(key);
  }
  const versions = new Map<string, string>();
  for (const skill of s.all("skill").sort((a, b) => a.created - b.created)) {
    if (skill.originChat !== chat) continue;
    const primary = versions.get(skill.hash);
    if (primary) {
      if (
        apply &&
        permitted(work, chat, "skill_learn", { priorId: primary }) &&
        permitted(work, chat, "skill_remove", { id: skill.id }) &&
        work.skills.mergeDraft(skill.id, primary)
      )
        result.merged.push(skill.id);
      else result.duplicates.push(skill.id);
    } else versions.set(skill.hash, skill.id);
    if (!skill.enabled || skill.evidence === "verified") continue;
    const { uses, successes } = stats.summarize(skill);
    if (apply && uses && successes / uses >= 0.8) {
      s.patch(skill.id, { evidence: "verified" });
      result.promoted.push(skill.id);
    }
  }
  if (apply)
    auditSkills(
      s,
      rules.filter((r) => r.spec.scope.conversationId === chat),
    );
}
