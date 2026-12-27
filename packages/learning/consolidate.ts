import { setRuleState } from "../behavior/versions.ts";
import { promotionEligible, type Evidence } from "../skills/evidence.ts";
import { auditSkills } from "../behavior/skillNodes.ts";
import type { Node } from "../behavior/evaluator.ts";
import type { MemoryItem } from "../contracts/index.ts";
import type { LearningHost } from "./types.ts";
import { learningCapabilities } from "../contracts/policies.ts";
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
  work: LearningHost,
  conversationId: string,
  result: Outcomes,
  stats: Evidence,
) {
  const { s } = work;
  const apply = learningCapabilities(s.prefs()["learning.mode"]).autoApply;
  const rules = s.all("rule");
  const seenRules = new Set<string>();
  for (const rule of rules.sort(
    (left, right) =>
      Number(left.origin === "agent") - Number(right.origin === "agent") ||
      left.created - right.created,
  )) {
    const { root, phase, on } = rule.spec;
    if (!rule.enabled || phase !== "context") continue;
    const key = digest([on, shape(root)]);
    if (seenRules.has(key) && rule.origin === "agent") {
      result.duplicates.push(rule.id);
      if (
        apply &&
        permitted(work, conversationId, "tree_evolve", { id: rule.id })
      ) {
        setRuleState(s, rule, false, {
          disabledReason: "An identical context rule already exists",
        });
        result.disabled.push(rule.id);
      }
    }
    seenRules.add(key);
  }
  const seenSkills = new Map<string, string>();
  for (const skill of s
    .all("skill")
    .sort((left, right) => left.created - right.created)) {
    if (skill.originConversationId !== conversationId) continue;
    const key =
      skill.kindName === "program"
        ? "program:" + digest(skill.program ?? "")
        : "skill:" + skill.hash;
    if (seenSkills.has(key)) {
      if (
        apply &&
        permitted(work, conversationId, "skill_remove", { id: skill.id }) &&
        work.skills.mergeDuplicate(skill.id)
      )
        result.merged.push(skill.id);
      else result.duplicates.push(skill.id);
    } else seenSkills.set(key, skill.id);
    if (!skill.enabled || skill.status !== "provisional") continue;
    if (apply && promotionEligible(skill, stats.summarize(skill))) {
      const versions = (skill.versions ?? []).map((version: any) =>
        version.version === skill.activeVersion
          ? { ...version, status: "effective" }
          : version,
      );
      s.patch(skill.id, { versions, status: "effective" });
      result.promoted.push(skill.id);
    }
  }
  if (apply) auditSkills(s, rules);
}

export function consolidateMemories(
  work: LearningHost,
  conversationId: string,
  memories: MemoryItem[],
  result: Outcomes,
) {
  const apply = learningCapabilities(work.s.prefs()["learning.mode"]).autoApply;
  if (apply) {
    for (const id of work.memory.expireStale(conversationId)) {
      result.archived.push(id);
    }
  }
  const referenced = new Set<string>();
  for (const rule of work.s.all("rule")) references(rule.spec.root, referenced);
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
      row.conversation,
      entry.visibility,
      row.content,
    ]);
    if (seen.has(key)) {
      result.duplicates.push(row.id);
      if (
        apply &&
        !referenced.has(row.id) &&
        !referenced.has(row.address) &&
        permitted(work, conversationId, "memory_archive", { id: row.id })
      ) {
        work.memory.change(conversationId, "archive", {
          id: row.id,
          expectedRevision: row.revision,
        });
        result.archived.push(row.id);
      }
    }
    seen.add(key);
  }
}
