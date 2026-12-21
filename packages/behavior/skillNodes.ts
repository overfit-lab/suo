import { setRuleState } from "./versions.ts";
import { readyProgram } from "../skills/definition.ts";
import { recentEvidence } from "../skills/evidence.ts";
import type { Item } from "../contracts/index.ts";
import { ensure, type Store } from "../storage/index.ts";
import type { Node } from "./evaluator.ts";

function resolve(store: Store, node: Node) {
  const row = store.get(node.skillId);
  return row?.kind === "skill" &&
    row.version === node.version &&
    row.kindName === "program" &&
    row.program &&
    !row.archived
    ? row
    : undefined;
}

function broken(store: Store, node: Node, requireReady = false): boolean {
  if (node.type === "skill" && !node.builtin) {
    const skill = resolve(store, node);
    return !skill || (requireReady && !readyProgram(skill));
  }
  return !!node.children?.some((child) => broken(store, child, requireReady));
}

// A compiled shortcut may only replace the assistant while its exact version is usable.
export function shortcutAvailable(
  store: Store,
  rule: Item,
  projectId?: string,
) {
  if (!rule.source || rule.origin !== "agent" || rule.spec.phase !== "event")
    return true;
  return (
    (rule.spec.scope.projectId ?? null) === (projectId ?? null) &&
    !broken(store, rule.spec.root, true)
  );
}

const reason = "请为技能节点选择有效的程序版本。说明型技能供助手参考。";

export function validateSkills(store: Store, root: Node) {
  ensure(!broken(store, root), reason);
}

function learnedRule(store: Store, rule: Item) {
  const current = store.get(rule.id);
  if (
    !current?.enabled ||
    current.version !== rule.version ||
    current.origin !== "agent"
  )
    return;
  return current;
}

function demote(store: Store, rule: Item, message = reason) {
  if (!learnedRule(store, rule)) return;
  setRuleState(store, rule, false, {
    evidence: "proposed",
    disabledReason: message,
  });
}

export function auditSkills(store: Store, rules = store.all("rule")) {
  for (const rule of rules)
    if (
      rule.enabled &&
      rule.origin === "agent" &&
      broken(store, rule.spec.root)
    )
      demote(store, rule);
}

export function resolveSkill(store: Store, rule: Item | undefined, node: Node) {
  const skill = resolve(store, node);
  if (!skill && rule) demote(store, rule);
  ensure(skill, reason);
  return skill;
}

export function countSkill(
  store: Store,
  rule: Item,
  node: Node,
  passed: boolean,
) {
  const current = learnedRule(store, rule);
  if (!current) return;
  const outcomes = current.skillOutcomes ?? {};
  const { history, demote: failed } = recentEvidence(
    outcomes[node.leafId] ?? [],
    { passed },
  );
  if (failed) {
    demote(store, rule, "技能近期多次运行失败，请检查规则和技能版本。");
    return;
  }
  store.patch(rule.id, {
    skillOutcomes: { ...outcomes, [node.leafId]: history },
  });
}
