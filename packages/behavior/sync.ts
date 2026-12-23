import { isDeepStrictEqual } from "node:util";
import type { Guard } from "../contracts/tree.ts";
import { renamedStages } from "../learning/identity.ts";
import type { Store } from "../storage/index.ts";
import type { Entry } from "./root.ts";
import { retiredSeedNodeIds, seed } from "./seed.ts";
import { recordTree, treeFormat } from "./versions.ts";

function* walk(entry: Entry): Generator<Entry> {
  yield entry;
  for (const child of entry.children ?? []) yield* walk(child);
}

function dropRetired(root: Entry) {
  let changed = false;
  for (const group of walk(root)) {
    const children = group.children;
    if (!children) continue;
    for (let index = children.length - 1; index >= 0; index--) {
      if (!retiredSeedNodeIds.has(children[index].id)) continue;
      children.splice(index, 1);
      if (group.customStart !== undefined && index < group.customStart)
        group.customStart -= 1;
      changed = true;
    }
  }
  return changed;
}

// Insert built-in nodes added by newer releases, keeping the seed order and
// respecting nodes the owner removed on purpose.
function addMissing(root: Entry, fresh: Entry, tombstones: Set<string>) {
  const existing = new Set([...walk(root)].map((entry) => entry.id));
  let changed = false;
  for (const seedGroup of walk(fresh)) {
    if (!seedGroup.mount) continue;
    const group = [...walk(root)].find((entry) => entry.id === seedGroup.id);
    if (!group?.children) continue;
    const builtin = seedGroup.children ?? [];
    builtin.forEach((seedChild, position) => {
      if (existing.has(seedChild.id) || tombstones.has(seedChild.id)) return;
      const children = group.children!;
      const next = builtin
        .slice(position + 1)
        .map((sibling) =>
          children.findIndex((child) => child.id === sibling.id),
        )
        .find((index) => index >= 0);
      const index = next ?? children.length;
      const tail = group.customStart === children.length;
      children.splice(index, 0, structuredClone(seedChild));
      if (
        group.customStart !== undefined &&
        (index < group.customStart || (tail && index === group.customStart))
      )
        group.customStart += 1;
      existing.add(seedChild.id);
      changed = true;
    });
  }
  return changed;
}

const retiredNoticeKinds = new Set([
  "approval.created",
  "feed.new_item",
  "email.message",
]);

function oldNoticeGuard(guard: Guard | undefined): boolean {
  if (!guard || typeof guard !== "object") return false;
  if ("path" in guard)
    return (
      guard.path === "event.kind" &&
      (guard.op === "eq" || guard.op === "ne") &&
      retiredNoticeKinds.has(String(guard.value))
    );
  if ("not" in guard) return oldNoticeGuard(guard.not);
  const children = "all" in guard ? guard.all : guard.any;
  return Array.isArray(children) && children.some(oldNoticeGuard);
}

// Earlier seeds suppressed individual event kinds in default_notice.when.
function migrateNoticeGuard(root: Entry, fresh: Entry) {
  const current = [...walk(root)].find(
    (entry) => entry.id === "default_notice",
  );
  const latest = [...walk(fresh)].find(
    (entry) => entry.id === "default_notice",
  );
  if (!current || !latest || !oldNoticeGuard(current.when)) return false;
  current.when = structuredClone(latest.when) as Guard;
  return true;
}

export function migrateLearning(
  root: Entry,
  fresh: Entry,
  tombstones: Set<string>,
) {
  for (const [old, id] of renamedStages) {
    if (tombstones.delete(old)) tombstones.add(id);
  }
  const defaults = new Map([...walk(fresh)].map((entry) => [entry.id, entry]));
  const previousBranch = {
    all: [
      {
        all: [
          { path: "busy", op: "eq", value: false },
          { path: "pendingWork", op: "eq", value: false },
        ],
      },
      { path: "quiet", op: "eq", value: false },
    ],
  };
  const previousEvolution = {
    any: [
      { path: "learning.turns", op: "gte", ref: "limits.turns" },
      { path: "learning.memories", op: "gte", ref: "limits.memories" },
      {
        all: [
          { path: "learning.memories", op: "gt", value: 0 },
          { path: "learning.pressure", op: "gte", ref: "limits.pressure" },
        ],
      },
    ],
  };
  let changed = false;
  for (const entry of [...walk(root)]) {
    const id = renamedStages.get(entry.id) ?? entry.id;
    if (
      ![
        "learning_evolution",
        "consolidation",
        ...renamedStages.values(),
      ].includes(id)
    )
      continue;
    const latest = defaults.get(id)!;
    const guard = entry.when;
    if (entry.id !== id) {
      entry.id = id;
      entry.builtin = latest.builtin;
    }
    entry.description = latest.description;
    entry.requires = latest.requires;
    if (
      !guard ||
      isDeepStrictEqual(guard, previousBranch) ||
      isDeepStrictEqual(guard, previousEvolution) ||
      (id === "consolidation" &&
        isDeepStrictEqual(guard, { path: "busy", op: "eq", value: false })) ||
      (id === "memory_consolidation" &&
        "path" in guard &&
        ["learning.turns", "learning.reviewTurns"].includes(guard.path) &&
        guard.op === "gt" &&
        guard.value === 0)
    )
      entry.when = latest.when;
    else if (
      id === "consolidation" &&
      latest.when &&
      !isDeepStrictEqual(guard, latest.when)
    )
      entry.when = { all: [latest.when, guard] };
    if (
      id === "learning_evolution" &&
      entry.children &&
      !tombstones.has("experience_curation") &&
      ![...walk(root)].some((node) => node.id === "experience_curation")
    )
      entry.children.unshift(
        structuredClone(defaults.get("experience_curation")!),
      );
    changed = true;
  }
  return addMissing(root, fresh, tombstones) || changed;
}

export function syncSeedTree(s: Store, settings: Record<string, any>) {
  const root = structuredClone(settings.root) as Entry;
  const fresh = seed();
  const tombstones = new Set<string>(settings.tombstones ?? []);
  const format = Number(settings.format ?? 0);
  const upgrading = format < treeFormat;
  const changes = [
    dropRetired(root),
    upgrading
      ? migrateLearning(root, fresh, tombstones)
      : addMissing(root, fresh, tombstones),
    migrateNoticeGuard(root, fresh),
  ];
  const changed = changes.some(Boolean);
  if (!changed && !upgrading) return;
  if (!changed) {
    s.put(
      "treeSettings",
      { ...settings, format: treeFormat },
      "bot_tree",
      settings.revision,
    );
    return;
  }
  const { limits } = settings;
  const version = (settings.version ?? 0) + 1;
  const commit = recordTree(
    s.home,
    { root, limits, tombstones: [...tombstones] },
    "root",
    "save",
  );
  s.put(
    "treeSettings",
    {
      root,
      limits,
      format: treeFormat,
      tombstones: [...tombstones],
      version,
      commit,
    },
    "bot_tree",
    settings.revision,
  );
}
