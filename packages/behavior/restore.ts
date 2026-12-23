import { thresholds } from "../contracts/learning.ts";
import { ensure, type Store } from "../storage/index.ts";
import type { TreeActivity } from "./activity.ts";
import { ruleSchema, validateTree, type Node } from "./evaluator.ts";
import { seed } from "./seed.ts";
import { migrateLearning } from "./sync.ts";
import { validateSkills } from "./skillNodes.ts";
import {
  readTreeCommit,
  recordTree,
  treeFormat,
  type RuleSnapshot,
} from "./versions.ts";

function currentState(store: Store, revision: number) {
  const state = store.need("bot_tree", "treeSettings");
  ensure(revision === state.version, "行为树已变更，请刷新", 409);
  ensure(
    !store.byStatus("execution", "running").length,
    "有规则正在执行，请在执行结束后恢复",
    409,
  );
  return state;
}

function save(
  store: Store,
  state: Record<string, any>,
  tree: { root: unknown; limits: unknown; tombstones: string[] },
  target: string,
  rules?: RuleSnapshot[],
) {
  const commit = recordTree(
    store.home,
    tree as Parameters<typeof recordTree>[1],
    target,
    "restore",
    rules,
  );
  return store.put(
    "treeSettings",
    { ...tree, format: treeFormat, version: state.version + 1, commit },
    "bot_tree",
    state.revision,
  );
}

function restoreRules(
  store: Store,
  activity: TreeActivity,
  snapshots: RuleSnapshot[],
) {
  const validated = snapshots.map((snapshot): RuleSnapshot => {
    const spec = ruleSchema.parse(structuredClone(snapshot.spec));
    validateTree(spec.root as Node, spec.phase);
    validateSkills(store, spec.root as Node);
    return { ...snapshot, spec };
  });
  const wanted = new Set(validated.map((rule) => rule.id));
  for (const rule of store.all("rule", undefined, -1)) {
    if (wanted.has(rule.id)) continue;
    for (const row of store.all("ruleCooldown"))
      if (row.id.startsWith(`cooldown_${rule.id}_`)) store.del(row.id);
    activity.clear(rule.id);
    store.del(rule.id);
  }
  const history = store.all("ruleVersion", undefined, -1);
  return validated.map((snapshot): RuleSnapshot => {
    const old = store.get(snapshot.id);
    const unchanged =
      old &&
      old.title === snapshot.title &&
      old.enabled === snapshot.enabled &&
      JSON.stringify(old.spec) === JSON.stringify(snapshot.spec);
    const latest = Math.max(
      old?.version ?? 0,
      ...history
        .filter((row) => row.ruleId === snapshot.id)
        .map((row) => row.version),
    );
    return {
      ...snapshot,
      version: unchanged ? old.version : latest + 1,
    };
  });
}

function sameRuleMetadata(old: Record<string, any>, snapshot: RuleSnapshot) {
  if (snapshot.origin !== undefined && snapshot.origin !== old.origin)
    return false;
  if (snapshot.source !== undefined && snapshot.source !== old.source)
    return false;
  if (
    snapshot.skillOutcomes !== undefined &&
    JSON.stringify(snapshot.skillOutcomes) !==
      JSON.stringify(old.skillOutcomes ?? {})
  )
    return false;
  if (
    snapshot.disabledReason !== undefined &&
    snapshot.disabledReason !== old.disabledReason
  )
    return false;
  if (snapshot.hits !== undefined && snapshot.hits !== old.hits) return false;
  if (
    snapshot.lastHit !== undefined &&
    snapshot.lastHit !== (old.lastHit ?? null)
  )
    return false;
  return true;
}

// Return the tree and its rules to the state stored by an earlier commit.
export function restoreTree(
  store: Store,
  activity: TreeActivity,
  sha: string,
  revision: number,
) {
  const state = currentState(store, revision);
  const target = readTreeCommit(store.home, sha);
  if (target.format < treeFormat) {
    const tombstones = new Set(target.tombstones);
    migrateLearning(target.root, seed(), tombstones);
    target.tombstones = [...tombstones];
  }
  const root = target.root as unknown as Node;
  validateTree(root, "event", { entry: true });
  validateSkills(store, root);
  const limits = thresholds.parse(target.limits ?? {});
  return store.tx(() => {
    const rules = restoreRules(store, activity, target.rules);
    const saved = save(
      store,
      state,
      { root: target.root, limits, tombstones: target.tombstones },
      sha.slice(0, 8),
      rules,
    );
    for (const rule of rules) {
      const old = store.get(rule.id);
      const unchanged =
        old &&
        old.version === rule.version &&
        old.title === rule.title &&
        old.enabled === rule.enabled &&
        JSON.stringify(old.spec) === JSON.stringify(rule.spec) &&
        sameRuleMetadata(old, rule);
      if (unchanged) continue;
      if (old?.version !== rule.version)
        store.put("ruleVersion", {
          ruleId: rule.id,
          version: rule.version,
          spec: rule.spec,
          commit: saved.commit,
          title: rule.title,
        });
      store.put(
        "rule",
        {
          title: rule.title,
          spec: rule.spec,
          version: rule.version,
          commit: saved.commit,
          enabled: rule.enabled,
          origin: rule.origin ?? old?.origin ?? "owner",
          ...(rule.source !== undefined
            ? { source: rule.source }
            : old?.source !== undefined
              ? { source: old.source }
              : {}),
          skillOutcomes: rule.skillOutcomes ?? old?.skillOutcomes ?? {},
          disabledReason:
            rule.disabledReason !== undefined
              ? rule.disabledReason
              : (old?.disabledReason ?? null),
          hits: rule.hits ?? old?.hits ?? 0,
          lastHit:
            rule.lastHit !== undefined
              ? rule.lastHit
              : (old?.lastHit ?? null),
        },
        rule.id,
      );
    }
    return store.need("bot_tree", "treeSettings");
  });
}

// Replace the built-in tree with the default one while keeping custom rules.
export function resetTree(store: Store, revision: number) {
  const state = currentState(store, revision);
  return store.tx(() =>
    save(
      store,
      state,
      { root: seed(), limits: thresholds.parse({}), tombstones: [] },
      "default",
    ),
  );
}
