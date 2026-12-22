import { setRuleState } from "./versions.ts";
import { readyProgram } from "../skills/definition.ts";
import { recentEvidence } from "../skills/evidence.ts";
import type { Item } from "../contracts/index.ts";
import { ensure, type Store } from "../storage/index.ts";
import type { Node } from "./evaluator.ts";

function familyId(store: Store, ref: string | undefined): string | undefined {
  if (!ref) return undefined;
  if (store.all("skill").some((row) => row.skillId === ref)) return ref;
  const row = store.get(ref);
  return row?.kind === "skill" ? row.skillId : undefined;
}

function programVersions(store: Store, ref: string | undefined): Item[] {
  const family = familyId(store, ref);
  if (!family) return [];
  return store
    .all("skill")
    .filter(
      (row) =>
        row.skillId === family &&
        row.kindName === "program" &&
        row.program &&
        !row.archived,
    );
}

function activeProgram(
  store: Store,
  ref: string | undefined,
): Item | undefined {
  return programVersions(store, ref)
    .filter((row) => row.enabled)
    .sort((a, b) => b.version - a.version)[0];
}

export function normalizeSkillNodes(store: Store, root: Node): boolean {
  let changed = false;
  if (root.type === "skill" && !root.builtin) {
    const row =
      typeof root.skillId === "string" ? store.get(root.skillId) : undefined;
    if (row?.kind === "skill" && row.skillId !== root.skillId) {
      root.skillId = row.skillId;
      changed = true;
    }
    if ("version" in root) {
      delete root.version;
      changed = true;
    }
  }
  for (const child of root.children ?? []) {
    if (normalizeSkillNodes(store, child)) changed = true;
  }
  return changed;
}

export function migrateSkillNodes(store: Store) {
  for (const rule of store.all("rule")) {
    if (!rule.spec?.root) continue;
    const spec = structuredClone(rule.spec);
    if (normalizeSkillNodes(store, spec.root as Node)) {
      store.patch(rule.id, { spec });
    }
  }
  const tree = store.get("bot_tree");
  if (tree?.root) {
    const root = structuredClone(tree.root);
    if (normalizeSkillNodes(store, root as Node)) {
      store.patch("bot_tree", { root });
    }
  }
}

function broken(store: Store, node: Node, requireReady = false): boolean {
  if (node.type === "skill" && !node.builtin) {
    if (requireReady) {
      const active = activeProgram(store, node.skillId);
      return !active || !readyProgram(active);
    }
    return programVersions(store, node.skillId).length === 0;
  }
  return !!node.children?.some((child) => broken(store, child, requireReady));
}

// A compiled shortcut may only replace the assistant while its active version is usable.
export function shortcutAvailable(store: Store, rule: Item) {
  if (!rule.source || rule.origin !== "agent" || rule.spec.phase !== "event")
    return true;
  return !broken(store, rule.spec.root, true);
}

const reason = "请为技能节点选择有效的程序技能。说明型技能供助手参考。";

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
  const versions = programVersions(store, node.skillId);
  if (!versions.length) {
    if (rule) demote(store, rule);
    ensure(false, reason);
  }
  const active = versions
    .filter((row) => row.enabled)
    .sort((a, b) => b.version - a.version)[0];
  ensure(active, "该技能当前未启用任何版本，请先在技能页启用一个版本。");
  return active;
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
