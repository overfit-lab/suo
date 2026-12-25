import type { Parent } from "../contracts/behavior.ts";
import { thresholds, type Limits } from "../contracts/learning.ts";
import { learningCapabilities } from "../contracts/policies.ts";
import type {
  BuiltinSkill,
  Guard,
  Invariant,
  Provider,
} from "../contracts/tree.ts";
import type { Item } from "../contracts/index.ts";
import type { Store } from "../storage/index.ts";
import type { Node } from "./evaluator.ts";
import { seed } from "./seed.ts";
import { modelEntryTitle } from "./modelNames.ts";
import { recordTree, treeFormat } from "./versions.ts";
import { syncSeedTree } from "./sync.ts";

export interface Entry extends Node {
  id: string;
  title?: string;
  description: string;
  enabled: boolean;
  invariant?: Invariant;
  locked?: boolean;
  lockedPosition?: boolean;
  phase?: string;
  on?: string;
  when?: Guard;
  requires?: Guard;
  providers?: Provider[];
  builtin?: BuiltinSkill;
  agent?: string;
  mount?: Parent;
  customStart?: number;
  wrapper?: boolean;
  children?: Entry[];
  rule?: Item;
}
export type Definition = Entry & {
  children: Entry[];
  revision: number;
  limits: Limits;
};

function nodeForAgent(node: Record<string, any>): Record<string, any> {
  const { leafId, ...rest } = node;
  return Object.fromEntries(
    Object.entries(rest).map(([key, value]) => [
      key,
      Array.isArray(value)
        ? value.map((item) =>
            item && typeof item === "object" ? nodeForAgent(item) : item,
          )
        : value && typeof value === "object"
          ? nodeForAgent(value)
          : value,
    ]),
  );
}

export function ruleForAgent(rule: Item) {
  return {
    id: rule.id,
    title: rule.title,
    version: rule.version,
    revision: rule.revision,
    enabled: !!rule.enabled,
    spec: nodeForAgent(rule.spec),
  };
}

function entryForAgent(entry: Entry): Record<string, any> {
  const {
    rule,
    leafId,
    locked,
    lockedPosition,
    mount,
    customStart,
    wrapper,
    optional,
    failOnError,
    priority,
    ...rest
  } = entry;
  return {
    ...rest,
    title: entry.title ?? modelEntryTitle(entry),
    ...(rule ? { rule: ruleForAgent(rule) } : {}),
    ...(entry.children
      ? { children: entry.children.map(entryForAgent) }
      : {}),
  };
}

export function treeForAgent(definition: Definition) {
  return {
    ...entryForAgent(definition),
    revision: definition.revision,
    limits: definition.limits,
  };
}

export function* entries(root: Entry): Generator<Entry> {
  yield root;
  if (!root.rule)
    for (const child of root.children ?? []) yield* entries(child);
}

export function initializeTree(s: Store) {
  const settings = s.get("bot_tree");
  if (settings?.root) return syncSeedTree(s, settings);
  const root = seed();
  const limits = thresholds.parse(settings?.limits ?? {});
  s.tx(() => {
    const commit = recordTree(s, { root, limits, tombstones: [] });
    s.put(
      "treeSettings",
      {
        root,
        limits,
        tombstones: [],
        format: treeFormat,
        version: settings?.revision ?? 0,
        commit,
      },
      "bot_tree",
    );
  });
}

const rootCache = new WeakMap<Store, { key: string; value: Definition }>();

function rulesCacheKey(rules: Item[]) {
  if (!rules.length) return "";
  return rules
    .map((rule) => `${rule.id}:${rule.revision}:${rule.enabled ? 1 : 0}`)
    .join(",");
}

export function rootOf(store: Store, customRules?: Item[]): Definition {
  const settings = store.need("bot_tree", "treeSettings");
  const mode = store.prefs()["learning.mode"] ?? "";
  const rules = customRules ?? store.all("rule", undefined, -1);
  const cacheKey = `${settings.revision}:${settings.version}:${mode}:${rulesCacheKey(rules)}`;
  if (!customRules) {
    const hit = rootCache.get(store);
    if (hit?.key === cacheKey) return hit.value;
  }
  const root = structuredClone(settings.root) as Entry;
  const { limits, version } = settings;
  const { execute } = learningCapabilities(mode);
  const byParent = Map.groupBy(
    rules.toSorted(
      (a, b) =>
        a.spec.order - b.spec.order ||
        a.created - b.created ||
        a.id.localeCompare(b.id),
    ),
    (r) => r.spec.parent,
  );
  for (const branch of entries(root)) {
    if (!branch.mount) continue;
    const children = (byParent.get(branch.mount) ?? []).map((rule): Entry => ({
      ...rule.spec.root,
      id: rule.id,
      title: rule.title,
      description: rule.spec.on,
      rule,
      phase: rule.spec.phase,
      on: rule.spec.on,
      enabled: rule.enabled && (execute || rule.spec.phase === "before_action"),
      priority: 1,
    }));
    branch.children!.splice(branch.customStart!, 0, ...children);
  }
  const definition: Definition = {
    ...root,
    children: root.children ?? [],
    revision: version,
    limits,
  };
  if (!customRules) rootCache.set(store, { key: cacheKey, value: definition });
  return definition;
}
