import { createHash } from "node:crypto";
import type { Item } from "../contracts/index.ts";
import { ensure, Problem, type Store } from "../storage/index.ts";
import type { Entry } from "./root.ts";

export const treeFormat = 5;

export type CommitOperation = "save" | "delete" | "restore";
export type CommitTarget = "rule" | "node";
export interface CommitMetadata {
  readonly operation: CommitOperation;
  readonly target: CommitTarget;
  readonly id: string;
}

export type RuleSnapshot = {
  id: string;
  title: string;
  version: number;
  enabled: boolean;
  spec: Record<string, unknown>;
  origin?: string;
  source?: string;
  skillOutcomes?: Record<string, unknown>;
  disabledReason?: string | null;
  hits?: number;
  lastHit?: number | null;
};

export interface TreeSnapshot {
  format: number;
  root: Entry;
  limits: unknown;
  tombstones: string[];
}

const commitId = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

function snapshotRule(row: Item): RuleSnapshot {
  return {
    id: row.id,
    title: String(row.title ?? ""),
    version: Number(row.version ?? 1),
    enabled: !!row.enabled,
    spec: row.spec ?? {},
    ...(row.origin !== undefined ? { origin: row.origin } : {}),
    ...(row.source !== undefined ? { source: row.source } : {}),
    ...(row.skillOutcomes !== undefined
      ? { skillOutcomes: row.skillOutcomes }
      : {}),
    ...(row.disabledReason !== undefined
      ? { disabledReason: row.disabledReason }
      : {}),
    ...(row.hits !== undefined ? { hits: row.hits } : {}),
    ...(row.lastHit !== undefined ? { lastHit: row.lastHit } : {}),
  };
}

function currentRules(store: Store): RuleSnapshot[] {
  return store
    .all("rule", undefined, -1)
    .toSorted((a, b) => a.id.localeCompare(b.id))
    .map(snapshotRule);
}

function flattenEntries(
  root: Entry,
  parent: string | null = null,
  order = 0,
  out = new Map<string, string>(),
) {
  if (root.rule) return out;
  const { children, rule, ...fields } = root;
  const childIds = (children ?? [])
    .filter((child) => !child.rule)
    .map((child) => child.id);
  out.set(
    root.id,
    JSON.stringify(
      {
        ...fields,
        parent,
        order,
        ...(childIds.length ? { children: childIds } : {}),
      },
      null,
      2,
    ),
  );
  (children ?? [])
    .filter((child) => !child.rule)
    .forEach((child, index) => flattenEntries(child, root.id, index, out));
  return out;
}

function fileMap(tree: TreeSnapshot, rules: RuleSnapshot[]) {
  const map = new Map<string, string>();
  map.set(
    "manifest.json",
    JSON.stringify(
      {
        format: tree.format,
        root: tree.root.id,
        limits: tree.limits,
        tombstones: tree.tombstones,
      },
      null,
      2,
    ),
  );
  for (const [id, json] of flattenEntries(tree.root)) {
    map.set(`nodes/${id}.json`, json);
  }
  for (const rule of rules) {
    map.set(`nodes/${rule.id}.json`, JSON.stringify(rule, null, 2));
  }
  return map;
}

function unifiedSection(path: string, before?: string, after?: string) {
  if (before === after) return "";
  const lines: string[] = [
    `--- ${before === undefined ? "/dev/null" : `a/${path}`}`,
    `+++ ${after === undefined ? "/dev/null" : `b/${path}`}`,
  ];
  const oldLines = before === undefined ? [] : before.split("\n");
  const newLines = after === undefined ? [] : after.split("\n");
  let prefix = 0;
  while (
    prefix < oldLines.length &&
    prefix < newLines.length &&
    oldLines[prefix] === newLines[prefix]
  )
    prefix++;
  let oldEnd = oldLines.length - 1;
  let newEnd = newLines.length - 1;
  while (
    oldEnd >= prefix &&
    newEnd >= prefix &&
    oldLines[oldEnd] === newLines[newEnd]
  ) {
    oldEnd--;
    newEnd--;
  }
  lines.push(
    `@@ -${prefix + 1},${Math.max(0, oldEnd - prefix + 1)} +${prefix + 1},${Math.max(0, newEnd - prefix + 1)} @@`,
  );
  for (let i = prefix; i <= oldEnd; i++) lines.push(`-${oldLines[i]}`);
  for (let i = prefix; i <= newEnd; i++) lines.push(`+${newLines[i]}`);
  return lines.join("\n");
}

function computeDiff(
  prevTree: TreeSnapshot | undefined,
  prevRules: RuleSnapshot[] | undefined,
  nextTree: TreeSnapshot,
  nextRules: RuleSnapshot[],
) {
  const before = prevTree ? fileMap(prevTree, prevRules ?? []) : new Map<string, string>();
  const after = fileMap(nextTree, nextRules);
  const paths = [...new Set([...before.keys(), ...after.keys()])].sort();
  const sections: string[] = [];
  for (const path of paths) {
    const section = unifiedSection(path, before.get(path), after.get(path));
    if (section) sections.push(section);
  }
  return sections.join("\n");
}

function insertVersion(
  store: Store,
  operation: CommitOperation,
  target: CommitTarget,
  targetId: string,
  tree: TreeSnapshot,
  rules: RuleSnapshot[],
) {
  const prev = store.db
    .prepare(
      "SELECT sha, tree_json, rules_json FROM tree_versions ORDER BY seq DESC LIMIT 1",
    )
    .get() as
    | { sha: string; tree_json: string; rules_json: string }
    | undefined;
  const prevTree = prev ? (JSON.parse(prev.tree_json) as TreeSnapshot) : undefined;
  const prevRules = prev ? (JSON.parse(prev.rules_json) as RuleSnapshot[]) : undefined;
  const created = Date.now();
  const treeJson = JSON.stringify(tree);
  const rulesJson = JSON.stringify(rules);
  const diffText = computeDiff(prevTree, prevRules, tree, rules);
  const sha = createHash("sha256")
    .update(
      `${prev?.sha ?? ""}\0${created}\0${operation}\0${target}\0${targetId}\0${treeJson}\0${rulesJson}`,
    )
    .digest("hex")
    .slice(0, 40);
  store.db
    .prepare(
      `INSERT INTO tree_versions(sha, created, operation, target, target_id, tree_json, rules_json, diff_text)
       VALUES(?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(sha, created, operation, target, targetId, treeJson, rulesJson, diffText);
  return sha;
}

export function treeCommits(store: Store, offset: number) {
  const size = 20;
  const rows = store.db
    .prepare(
      `SELECT sha, created, operation, target_id
       FROM tree_versions
       ORDER BY seq DESC
       LIMIT ? OFFSET ?`,
    )
    .all(size + 1, Math.max(0, offset)) as Array<{
    sha: string;
    created: number;
    operation: CommitOperation;
    target_id: string;
  }>;
  const commits = rows.slice(0, size).map((row) => ({
    sha: row.sha,
    date: new Date(row.created).toISOString(),
    operation: row.operation,
    id: row.target_id,
  }));
  return {
    commits,
    nextOffset: rows.length > size ? offset + size : undefined,
  };
}

export function readTreeCommit(store: Store, sha: string) {
  ensure(commitId.test(sha), "请选择有效的版本");
  const row = store.db
    .prepare(
      "SELECT tree_json, rules_json FROM tree_versions WHERE sha = ?",
    )
    .get(sha) as { tree_json: string; rules_json: string } | undefined;
  if (!row) throw new Problem("这个版本无法恢复", 404);
  const tree = JSON.parse(row.tree_json) as TreeSnapshot;
  const rules = JSON.parse(row.rules_json) as RuleSnapshot[];
  ensure(tree && typeof tree.root === "object", "这个版本无法恢复", 404);
  return {
    root: tree.root,
    format: tree.format ?? treeFormat,
    limits: tree.limits,
    tombstones: tree.tombstones ?? [],
    rules,
  };
}

export function treeDiff(store: Store, sha: string) {
  ensure(commitId.test(sha), "请选择有效的版本");
  const row = store.db
    .prepare("SELECT diff_text FROM tree_versions WHERE sha = ?")
    .get(sha) as { diff_text: string } | undefined;
  if (!row) throw new Problem("请选择有效的版本", 404);
  return { diff: row.diff_text };
}

export function recordTree(
  store: Store,
  {
    root,
    limits,
    tombstones = [],
  }: { root: Entry; limits: unknown; tombstones?: string[] },
  targetId = "root",
  action: CommitOperation = "save",
  rules?: RuleSnapshot[],
) {
  return insertVersion(
    store,
    action,
    "node",
    targetId,
    { format: treeFormat, root, limits, tombstones },
    rules ?? currentRules(store),
  );
}

function currentTreeSnapshot(store: Store): TreeSnapshot {
  const settings = store.need("bot_tree", "treeSettings");
  return {
    format: Number(settings.format ?? treeFormat),
    root: settings.root as Entry,
    limits: settings.limits,
    tombstones: Array.isArray(settings.tombstones) ? settings.tombstones : [],
  };
}

export function recordRule(
  store: Store,
  id: string,
  {
    title,
    version,
    enabled,
    spec,
    ...metadata
  }: Pick<Item, "title" | "version" | "enabled" | "spec"> &
    Omit<RuleSnapshot, "id" | "title" | "version" | "enabled" | "spec">,
) {
  const nextRule: RuleSnapshot = {
    id,
    title: String(title ?? ""),
    version: Number(version ?? 1),
    enabled: !!enabled,
    spec,
    ...metadata,
  };
  const rules = currentRules(store).filter((row) => row.id !== id);
  rules.push(nextRule);
  rules.sort((a, b) => a.id.localeCompare(b.id));
  return insertVersion(
    store,
    "save",
    "rule",
    id,
    currentTreeSnapshot(store),
    rules,
  );
}

export function recordRuleDeletion(store: Store, id: string) {
  const rules = currentRules(store).filter((row) => row.id !== id);
  return insertVersion(
    store,
    "delete",
    "rule",
    id,
    currentTreeSnapshot(store),
    rules,
  );
}

export function setRuleState(
  store: Store,
  rule: Item,
  enabled: boolean,
  changes: Record<string, unknown> = {},
) {
  return store.tx(() => {
    const next: Record<string, any> = { ...rule, ...changes, enabled };
    const commit = recordRule(store, rule.id, {
      title: next.title,
      version: rule.version,
      enabled,
      spec: rule.spec,
      ...(next.origin !== undefined ? { origin: next.origin } : {}),
      ...(next.source !== undefined ? { source: next.source } : {}),
      ...(next.skillOutcomes !== undefined
        ? { skillOutcomes: next.skillOutcomes }
        : {}),
      ...(next.disabledReason !== undefined
        ? { disabledReason: next.disabledReason }
        : {}),
      ...(next.hits !== undefined ? { hits: next.hits } : {}),
      ...(next.lastHit !== undefined ? { lastHit: next.lastHit } : {}),
    });
    return store.patch(rule.id, { ...changes, enabled, commit });
  });
}
