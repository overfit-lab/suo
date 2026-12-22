import type { Guard } from "../contracts/tree.ts";
import type { Store } from "../storage/index.ts";
import type { Entry } from "./root.ts";
import { retiredSeedNodeIds, seed } from "./seed.ts";
import { recordTree } from "./versions.ts";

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
        .map((sibling) => children.findIndex((child) => child.id === sibling.id))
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

function refreshDefaults(root: Entry, fresh: Entry) {
  const current = [...walk(root)].find((entry) => entry.id === "default_notice");
  const latest = [...walk(fresh)].find((entry) => entry.id === "default_notice");
  const legacy = ["approval.created", "feed.new_item", "email.message"];
  if (
    !current ||
    !latest ||
    !legacy.some((kind) => JSON.stringify(current.when).includes(kind))
  )
    return false;
  current.when = structuredClone(latest.when) as Guard;
  return true;
}

// Bring a stored tree up to the built-in nodes of the running release.
export function syncSeedTree(s: Store, settings: Record<string, any>) {
  const root = structuredClone(settings.root) as Entry;
  const fresh = seed();
  const tombstones = new Set<string>(settings.tombstones ?? []);
  const changes = [
    dropRetired(root),
    addMissing(root, fresh, tombstones),
    refreshDefaults(root, fresh),
  ];
  if (!changes.some(Boolean)) return;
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
      format: 2,
      tombstones: [...tombstones],
      version,
      commit,
    },
    "bot_tree",
    settings.revision,
  );
}
