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

export const treeFormat = 5;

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

export type CommitOperation = "save" | "delete" | "restore";
export type CommitTarget = "rule" | "node";
export interface CommitMetadata {
  readonly operation: CommitOperation;
  readonly target: CommitTarget;
  readonly id: string;
}

const commitOperations = new Set<string>(["save", "delete", "restore"]);
const commitTargets = new Set<string>(["rule", "node"]);

export function parseCommitMessage(message: string): CommitMetadata | undefined {
  const parts = message.split(" ");
  if (
    parts.length < 4 ||
    parts[0] !== "Suo" ||
    !commitOperations.has(parts[1]) ||
    !commitTargets.has(parts[2])
  )
    return undefined;
  const id = parts.slice(3).join(" ");
  if (!id) return undefined;
  return {
    operation: parts[1] as CommitOperation,
    target: parts[2] as CommitTarget,
    id,
  };
}

export function treeCommits(home: string, offset: number) {
  const { git, initialized } = repository(home);
  const size = 20;
  let rows = "";
  if (initialized)
    try {
      rows = git(
        "log",
        `-${size + 1}`,
        `--skip=${offset}`,
        "--format=%H%x09%aI%x09%s",
      );
    } catch {
      rows = "";
    }
  const lines = rows ? rows.split("\n") : [];
  const commits = lines.slice(0, size).map((row) => {
    const [sha, date, message] = row.split("\t");
    const meta = parseCommitMessage(message ?? "");
    return {
      sha,
      date,
      operation: meta?.operation,
      id: meta?.id,
    };
  });
  return {
    commits,
    nextOffset: lines.length > size ? offset + size : undefined,
  };
}

const commitId = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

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

// Rebuild the tree and rule snapshots stored by one commit.
export function readTreeCommit(home: string, sha: string) {
  const { git, initialized } = repository(home);
  ensure(initialized && commitId.test(sha), "请选择有效的版本");
  const show = (path: string) => JSON.parse(git("show", `${sha}:${path}`));
  let manifest: {
    format?: number;
    root: string;
    limits: unknown;
    tombstones?: string[];
  };
  let files: string[];
  try {
    manifest = show("manifest.json");
    ensure(
      manifest &&
        typeof manifest === "object" &&
        typeof manifest.root === "string",
      "这个版本无法恢复",
      404,
    );
    files = git("ls-tree", "-r", "--name-only", sha, "--", "nodes")
      .split("\n")
      .filter((file) => file.endsWith(".json"));
  } catch (error) {
    if (error instanceof Problem) throw error;
    throw new Problem("这个版本无法恢复", 404);
  }
  const nodes = new Map<string, Record<string, any>>();
  const rules: RuleSnapshot[] = [];
  for (const file of files) {
    const id = file.slice("nodes/".length, -".json".length);
    const payload = show(file);
    if (id.startsWith("rule_")) {
      const {
        title,
        version,
        enabled,
        origin,
        source,
        skillOutcomes,
        disabledReason,
        hits,
        lastHit,
        ...spec
      } = payload;
      rules.push({
        id,
        title: String(title ?? ""),
        version: Number(version ?? 1),
        enabled: !!enabled,
        spec,
        ...(origin !== undefined ? { origin } : {}),
        ...(source !== undefined ? { source } : {}),
        ...(skillOutcomes !== undefined ? { skillOutcomes } : {}),
        ...(disabledReason !== undefined ? { disabledReason } : {}),
        ...(hits !== undefined ? { hits } : {}),
        ...(lastHit !== undefined ? { lastHit } : {}),
      });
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
    format: manifest.format ?? 0,
    limits: manifest.limits,
    tombstones: manifest.tombstones ?? [],
    rules,
  };
}

export function treeDiff(home: string, sha: string) {
  const { git, initialized } = repository(home);
  ensure(
    initialized && commitId.test(sha),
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

function snapshotFiles(dir: string) {
  const files = new Map<string, string>();
  const manifest = join(dir, "manifest.json");
  if (existsSync(manifest))
    files.set("manifest.json", readFileSync(manifest, "utf8"));
  const nodesDir = join(dir, "nodes");
  if (existsSync(nodesDir))
    for (const name of readdirSync(nodesDir))
      if (name.endsWith(".json"))
        files.set(`nodes/${name}`, readFileSync(join(nodesDir, name), "utf8"));
  return files;
}

function restoreFiles(dir: string, files: Map<string, string>) {
  const nodesDir = join(dir, "nodes");
  mkdirSync(nodesDir, { recursive: true, mode: 0o700 });
  const manifest = join(dir, "manifest.json");
  const content = files.get("manifest.json");
  if (content === undefined) rmSync(manifest, { force: true });
  else writeFileSync(manifest, content, { mode: 0o600 });
  for (const name of readdirSync(nodesDir)) {
    if (!name.endsWith(".json")) continue;
    if (!files.has(`nodes/${name}`))
      rmSync(join(nodesDir, name), { force: true });
  }
  for (const [name, value] of files)
    if (name.startsWith("nodes/"))
      writeFileSync(join(dir, name), value, { mode: 0o600 });
}

function rulePayload(rule: RuleSnapshot) {
  return {
    title: rule.title,
    version: rule.version,
    enabled: rule.enabled,
    ...(rule.origin !== undefined ? { origin: rule.origin } : {}),
    ...(rule.source !== undefined ? { source: rule.source } : {}),
    ...(rule.skillOutcomes !== undefined
      ? { skillOutcomes: rule.skillOutcomes }
      : {}),
    ...(rule.disabledReason !== undefined
      ? { disabledReason: rule.disabledReason }
      : {}),
    ...(rule.hits !== undefined ? { hits: rule.hits } : {}),
    ...(rule.lastHit !== undefined ? { lastHit: rule.lastHit } : {}),
    ...rule.spec,
  };
}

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
  let previousHead: string | undefined;
  try {
    previousHead = git("rev-parse", "--verify", "HEAD");
  } catch {
    previousHead = undefined;
  }
  const previousFiles = snapshotFiles(dir);
  try {
    const nodesDir = join(dir, "nodes");
    const flat = flattenEntries(root);
    const manifestPath = join(dir, "manifest.json");
    writeFileSync(
      manifestPath,
      JSON.stringify(
        { format: treeFormat, root: root.id, limits, tombstones },
        null,
        2,
      ),
      { mode: 0o600 },
    );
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
        JSON.stringify(rulePayload(rule), null, 2),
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
  } catch (error) {
    restoreFiles(dir, previousFiles);
    try {
      if (previousHead)
        git("reset", "-q", previousHead, "--", "manifest.json", "nodes");
      else
        git(
          "rm",
          "-r",
          "--cached",
          "--ignore-unmatch",
          "-q",
          "--",
          "manifest.json",
          "nodes",
        );
    } catch {}
    throw error;
  }
}

// Each rule commit is stored in its own file under nodes/<id>.json.
export function recordRevision(
  home: string,
  id: string,
  snapshot: object | null,
) {
  const { dir, git } = ensureRepo(home);
  let previousHead: string | undefined;
  try {
    previousHead = git("rev-parse", "--verify", "HEAD");
  } catch {
    previousHead = undefined;
  }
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
    try {
      if (previousHead) git("reset", "-q", previousHead, "--", file);
      else git("rm", "--cached", "--ignore-unmatch", "-q", "--", file);
    } catch {}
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
    ...metadata
  }: Pick<Item, "title" | "version" | "enabled" | "spec"> &
    Omit<RuleSnapshot, "id" | "title" | "version" | "enabled" | "spec">,
) {
  return recordRevision(store.home, id, {
    title,
    version,
    enabled,
    ...metadata,
    ...spec,
  });
}
export function setRuleState(
  store: Store,
  rule: Item,
  enabled: boolean,
  changes: Record<string, unknown> = {},
) {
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
}
