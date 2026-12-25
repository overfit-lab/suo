import { thresholds } from "../contracts/learning.ts";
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
    if (!seedGroup.mount && seedGroup.id !== "learning_evolution") continue;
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

export function syncSeedTree(s: Store, settings: Record<string, any>) {
  const root = structuredClone(settings.root) as Entry;
  const fresh = seed();
  const tombstones = new Set<string>(settings.tombstones ?? []);
  const format = Number(settings.format ?? 0);
  const upgrading = format < treeFormat;
  const changed = [
    dropRetired(root),
    addMissing(root, fresh, tombstones),
  ].some(Boolean);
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
  const limits = thresholds.parse(settings.limits ?? {});
  const version = (settings.version ?? 0) + 1;
  s.tx(() => {
    const commit = recordTree(
      s,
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
  });
}
