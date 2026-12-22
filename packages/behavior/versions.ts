import type { Item } from "../contracts/index.ts";
import type { Store } from "../storage/index.ts";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { ensure, Problem } from "../storage/index.ts";
import type { Entry } from "./root.ts";

function repository(home: string) {
  const dir = join(home, "tree");
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=Suo",
        "-c",
        "user.email=suo@localhost",
        "-c",
        "commit.gpgSign=false",
        ...args,
      ],
      {
        cwd: dir,
        encoding: "utf8",
        timeout: 5000,
        stdio: ["ignore", "pipe", "pipe"],
      },
    ).trim();
  return { dir, git, initialized: existsSync(join(dir, ".git")) };
}

function ensureRepo(home: string) {
  const repo = repository(home);
  mkdirSync(join(repo.dir, "nodes"), { recursive: true, mode: 0o700 });
  if (!repo.initialized) repo.git("init", "-q");
  return repo;
}

export function treeCommits(home: string, offset: number) {
  const { git, initialized } = repository(home);
  const size = 20;
  const rows =
    initialized && git("branch", "--list")
      ? git(
          "log",
          `-${size + 1}`,
          `--skip=${offset}`,
          "--format=%H%x09%aI%x09%s",
        )
      : "";
  const lines = rows ? rows.split("\n") : [];
  const commits = lines.slice(0, size).map((row) => {
    const [sha, date, message] = row.split("\t");
    const [, operation, id] =
      /^Suo (save|delete|restore) (?:rule|node) (.+)$/.exec(message) ?? [];
    return { sha, date, operation, id };
  });
  return {
    commits,
    nextOffset: lines.length > size ? offset + size : undefined,
  };
}

const commitId = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

// Rebuild the tree and rule snapshots stored by one commit.
export function readTreeCommit(home: string, sha: string) {
  const { git, initialized } = repository(home);
  ensure(initialized && commitId.test(sha), "请选择有效的版本");
  const show = (path: string) => JSON.parse(git("show", `${sha}:${path}`));
  let manifest: {
    root: string;
    limits: unknown;
    tombstones?: string[];
  };
  let files: string[];
  try {
    manifest = show("manifest.json");
    files = git("ls-tree", "-r", "--name-only", sha, "--", "nodes")
      .split("\n")
      .filter((file) => file.endsWith(".json"));
  } catch {
    throw new Problem("这个版本无法恢复", 404);
  }
  const nodes = new Map<string, Record<string, any>>();
  const rules: RuleSnapshot[] = [];
  for (const file of files) {
    const id = file.slice("nodes/".length, -".json".length);
    const payload = show(file);
    if (id.startsWith("rule_")) {
      const { title, version, enabled, ...spec } = payload;
      rules.push({ id, title, version, enabled: !!enabled, spec });
    } else nodes.set(id, payload);
  }
  const build = (id: string, depth: number): Entry => {
    const payload = nodes.get(id);
    ensure(payload && depth <= 16, "这个版本无法恢复", 404);
    const { parent, order, children, ...fields } = payload;
    return {
      ...fields,
      ...(children
        ? {
            children: (children as string[]).map((child) =>
              build(child, depth + 1),
            ),
          }
        : {}),
    } as Entry;
  };
  return {
    root: build(manifest.root, 0),
    limits: manifest.limits,
    tombstones: manifest.tombstones ?? [],
    rules,
  };
}

export function treeDiff(home: string, sha: string) {
  const { git, initialized } = repository(home);
  ensure(
    initialized && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(sha),
    "请选择有效的版本",
  );
  return {
    diff: git(
      "show",
      "--format=",
      "--no-color",
      "--no-ext-diff",
      "--no-textconv",
      sha,
      "--",
      "manifest.json",
      "nodes/*.json",
      "*.json",
    ),
  };
}

function flattenEntries(
  root: Entry,
  parent: string | null = null,
  order = 0,
  out = new Map<string, Record<string, unknown>>(),
) {
  if (root.rule) return out;
  const { children, rule, ...fields } = root;
  const childIds = (children ?? [])
    .filter((child) => !child.rule)
    .map((child) => child.id);
  out.set(root.id, {
    ...fields,
    parent,
    order,
    ...(childIds.length ? { children: childIds } : {}),
  });
  (children ?? [])
    .filter((child) => !child.rule)
    .forEach((child, index) => flattenEntries(child, root.id, index, out));
  return out;
}

export type RuleSnapshot = {
  id: string;
  title: string;
  version: number;
  enabled: boolean;
  spec: Record<string, unknown>;
};

export function recordTree(
  home: string,
  {
    root,
    limits,
    tombstones = [],
  }: { root: Entry; limits: unknown; tombstones?: string[] },
  targetId = "root",
  action: "save" | "delete" | "restore" = "save",
  rules?: RuleSnapshot[],
) {
  const { dir, git } = ensureRepo(home);
  const nodesDir = join(dir, "nodes");
  const flat = flattenEntries(root);
  const manifestPath = join(dir, "manifest.json");
  const manifestContent = JSON.stringify(
    { format: 2, root: root.id, limits, tombstones },
    null,
    2,
  );
  writeFileSync(manifestPath, manifestContent, { mode: 0o600 });
  const rulePrefix = "rule_";
  for (const [id, payload] of flat) {
    const file = join(nodesDir, `${id}.json`);
    const next = JSON.stringify(payload, null, 2);
    if (!existsSync(file) || readFileSync(file, "utf8") !== next)
      writeFileSync(file, next, { mode: 0o600 });
  }
  const kept = new Set(rules?.map((rule) => rule.id));
  for (const rule of rules ?? [])
    writeFileSync(
      join(nodesDir, `${rule.id}.json`),
      JSON.stringify(
        {
          title: rule.title,
          version: rule.version,
          enabled: rule.enabled,
          ...rule.spec,
        },
        null,
        2,
      ),
      { mode: 0o600 },
    );
  for (const name of readdirSync(nodesDir)) {
    if (!name.endsWith(".json")) continue;
    const id = name.slice(0, -5);
    const isRule = id.startsWith(rulePrefix);
    if (isRule ? rules && !kept.has(id) : !flat.has(id))
      rmSync(join(nodesDir, name), { force: true });
  }
  git("add", "-A", "--", "manifest.json", "nodes");
  git("commit", "--allow-empty", "-qm", `Suo ${action} node ${targetId}`);
  return git("rev-parse", "HEAD");
}

// Each rule commit is stored in its own file under nodes/<id>.json.
export function recordRevision(
  home: string,
  id: string,
  snapshot: object | null,
) {
  const { dir, git } = ensureRepo(home);
  const file = join("nodes", `${id}.json`);
  const path = join(dir, file);
  const previous = existsSync(path) ? readFileSync(path) : undefined;
  const write = (content: string | Buffer) =>
    writeFileSync(path, content, { mode: 0o600 });
  try {
    if (snapshot) {
      write(JSON.stringify(snapshot, null, 2));
      git("add", "--", file);
    } else {
      rmSync(path, { force: true });
      const tracked = git("ls-files", "--", file);
      if (!tracked) return;
      git("rm", "-f", "--ignore-unmatch", "--", file);
    }
    git(
      "commit",
      "--allow-empty",
      "-qm",
      `Suo ${snapshot ? "save" : "delete"} rule ${id}`,
    );
  } catch (error) {
    if (previous) write(previous);
    else rmSync(path, { force: true });
    throw error;
  }
  return git("rev-parse", "HEAD");
}

export function recordRule(
  store: Store,
  id: string,
  {
    title,
    version,
    enabled,
    spec,
  }: Pick<Item, "title" | "version" | "enabled" | "spec">,
) {
  return recordRevision(store.home, id, { title, version, enabled, ...spec });
}
export function setRuleState(
  store: Store,
  rule: Item,
  enabled: boolean,
  changes: Record<string, unknown> = {},
) {
  const commit = recordRule(store, rule.id, {
    title: rule.title,
    version: rule.version,
    enabled,
    spec: rule.spec,
  });
  return store.patch(rule.id, { ...changes, enabled, commit });
}
