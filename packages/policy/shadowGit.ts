import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { existsSync } from "node:fs";
import {
  chmod,
  lstat,
  mkdir,
  open,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { ignoredFolders } from "../contracts/workspace.ts";
import { ensure, type Store, uid } from "../storage/index.ts";
import { canonical, containsPath } from "../workspaces/paths.ts";
import type { WorkspaceRef } from "../workspaces/index.ts";
import { credentialPath } from "./paths.ts";

const execFileAsync = promisify(execFile);

export type Version = { blob: string; mode: number; hash: string };
export type Change = { path: string; before?: Version; after?: string };

export const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const ZERO_SHA = "0000000000000000000000000000000000000000";
const GIT_MAX_BUFFER = 64 * 1024 * 1024;
const GC_INTERVAL_OPS = 50;
const CREDENTIAL_EXCLUDES = [
  ".env",
  ".env.*",
  "!.env.example",
  "!.env.sample",
  "!.env.template",
  "!.env.dist",
  "!.env.schema",
  "*.env",
  "*.key",
  "*.pem",
  "*.pfx",
  "*.p12",
  "*.kdbx",
  ".netrc",
  ".git-credentials",
  ".harness_env",
  ".pypirc",
  ".npmrc",
  ".credentials.json",
  "id_rsa",
  "id_rsa.*",
  "!id_rsa.pub",
  "id_dsa",
  "id_dsa.*",
  "!id_dsa.pub",
  "id_ed25519",
  "id_ed25519.*",
  "!id_ed25519.pub",
  "id_ecdsa",
  "id_ecdsa.*",
  "!id_ecdsa.pub",
  ".ssh/",
  ".aws/",
  ".gnupg/",
  ".kube/",
  ".azure/",
];

const ignored: Record<string, true> = Object.fromEntries(
  ignoredFolders.map((folder) => [folder, true]),
);
const gitProbeCache = new Map<string, Promise<boolean>>();
const repoInitLocks = new Map<string, Promise<string>>();
const repoWriteCounts = new Map<string, number>();

function gitBin() {
  return process.env.SUO_GIT_BIN || "git";
}

export async function gitAvailable(): Promise<boolean> {
  const bin = gitBin();
  let pending = gitProbeCache.get(bin);
  if (!pending) {
    pending = execFileAsync(bin, ["--version"], { timeout: 5000 }).then(
      () => true,
      () => false,
    );
    gitProbeCache.set(bin, pending);
  }
  return pending;
}

export function excludedPath(path: string) {
  return path.split(/[\\/]/).some((part) => ignored[part]);
}

function regularMode(mode: number) {
  return (mode & 0o111) !== 0 ? 0o755 : 0o644;
}

function versionOf(blob: string, mode: number): Version {
  const normalized = regularMode(mode);
  return {
    blob,
    mode: normalized,
    hash: `${normalized.toString(8)}:${blob}`,
  };
}

function parseGitMode(raw: string): number | undefined {
  if (raw === "100644") return 0o644;
  if (raw === "100755") return 0o755;
  return undefined;
}

function snapshotPath(root: string, path: string) {
  const file = join(root, path);
  ensure(
    path &&
      relative(root, file) === path &&
      containsPath(root, file) &&
      canonical(file) === file,
    "Check the file path",
    409,
  );
  return file;
}

function repoDir(s: Store, workspaceId: string) {
  const safe = workspaceId.replace(/[^a-zA-Z0-9._-]/g, "_");
  return join(s.home, "snapshots", safe);
}

function gitEnv(
  gitDir: string,
  workTree?: string,
  indexFile?: string,
): NodeJS.ProcessEnv {
  return {
    ...process.env,
    GIT_DIR: gitDir,
    GIT_INDEX_FILE: indexFile ?? join(gitDir, "index"),
    ...(workTree ? { GIT_WORK_TREE: workTree } : {}),
  };
}

async function git(
  args: string[],
  gitDir: string,
  workTree?: string,
  indexFile?: string,
): Promise<string> {
  const { stdout } = await execFileAsync(gitBin(), args, {
    env: gitEnv(gitDir, workTree, indexFile),
    encoding: "utf8",
    maxBuffer: GIT_MAX_BUFFER,
  });
  return stdout;
}

function scheduleMaintenance(gitDir: string) {
  const count = (repoWriteCounts.get(gitDir) ?? 0) + 1;
  repoWriteCounts.set(gitDir, count);
  if (count % GC_INTERVAL_OPS !== 0) return;
  void git(["gc", "--auto", "--quiet"], gitDir).catch(() => {});
}

export async function ensureShadowRepo(
  s: Store,
  workspace: WorkspaceRef,
): Promise<string> {
  const dir = repoDir(s, workspace.id);
  if (existsSync(join(dir, "HEAD"))) return dir;
  let pending = repoInitLocks.get(dir);
  if (!pending) {
    pending = (async () => {
      if (!existsSync(join(dir, "HEAD"))) {
        await mkdir(dir, { recursive: true, mode: 0o700 });
        await execFileAsync(gitBin(), ["init", "--bare", "--quiet", dir]);
        for (const [key, value] of [
          ["core.autocrlf", "false"],
          ["core.safecrlf", "false"],
          ["core.quotepath", "false"],
          ["core.precomposeunicode", "true"],
          ["gc.pruneExpire", "14.days.ago"],
        ])
          await git(["config", key, value], dir);
        await mkdir(join(dir, "info"), { recursive: true });
        const excludes = [
          ...ignoredFolders
            .filter((folder) => folder !== ".git")
            .map((folder) => `${folder}/`),
          ...CREDENTIAL_EXCLUDES,
        ];
        await writeFile(join(dir, "info", "exclude"), excludes.join("\n") + "\n");
      }
      return dir;
    })().finally(() => {
      repoInitLocks.delete(dir);
    });
    repoInitLocks.set(dir, pending);
  }
  return pending;
}

export async function hashDiskFile(
  gitDir: string,
  root: string,
  path: string,
  write: boolean,
): Promise<Version | undefined> {
  const file = snapshotPath(root, path);
  const info = await lstat(file).catch(() => undefined);
  if (!info || !info.isFile()) return undefined;
  const args = write
    ? ["hash-object", "-w", "--", file]
    : ["hash-object", "--", file];
  const blob = (await git(args, gitDir)).trim();
  if (write) scheduleMaintenance(gitDir);
  return versionOf(blob, info.mode);
}

export async function captureTree(
  s: Store,
  workspace: WorkspaceRef,
): Promise<string> {
  const gitDir = await ensureShadowRepo(s, workspace);
  if (!existsSync(workspace.root)) return EMPTY_TREE;
  const tempIndex = join(gitDir, `index.${uid("idx")}`);
  try {
    await git(["add", "-A", "--", "."], gitDir, workspace.root, tempIndex);
    const tree =
      (await git(["write-tree"], gitDir, workspace.root, tempIndex)).trim() ||
      EMPTY_TREE;
    scheduleMaintenance(gitDir);
    return tree;
  } finally {
    await rm(tempIndex, { force: true }).catch(() => {});
  }
}

export async function lsTreeSingle(
  gitDir: string,
  tree: string,
  path: string,
): Promise<Version | undefined> {
  if (!tree || tree === EMPTY_TREE) return undefined;
  const output = await git(["ls-tree", "-z", tree, "--", path], gitDir);
  if (!output) return undefined;
  const record = output.split("\0")[0];
  if (!record) return undefined;
  const tab = record.indexOf("\t");
  if (tab < 0) return undefined;
  const [rawMode, type, blob] = record.slice(0, tab).split(" ");
  if (type !== "blob") return undefined;
  const mode = parseGitMode(rawMode);
  if (mode === undefined) return undefined;
  return versionOf(blob, mode);
}

export async function diffTrees(
  gitDir: string,
  beforeTree: string,
  afterTree: string,
): Promise<Change[]> {
  if (beforeTree === afterTree) return [];
  const output = await git(
    ["diff-tree", "-r", "-z", "--no-renames", beforeTree, afterTree],
    gitDir,
  );
  if (!output) return [];
  const parts = output.split("\0");
  const changes: Change[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const meta = parts[i];
    const path = parts[i + 1];
    if (!meta || !path || excludedPath(path) || credentialPath(path)) continue;
    const fields = meta.replace(/^:/, "").split(" ");
    if (fields.length < 5) continue;
    const [oldModeRaw, newModeRaw, oldSha, newSha] = fields;
    const oldMode = parseGitMode(oldModeRaw);
    const newMode = parseGitMode(newModeRaw);
    const before =
      oldMode !== undefined && oldSha !== ZERO_SHA
        ? versionOf(oldSha, oldMode)
        : undefined;
    const after =
      newMode !== undefined && newSha !== ZERO_SHA
        ? versionOf(newSha, newMode)
        : undefined;
    if (!before && !after) continue;
    if (before?.hash === after?.hash) continue;
    changes.push({ path, before, after: after?.hash });
  }
  return changes;
}

export async function writeFileVersion(
  gitDir: string,
  root: string,
  path: string,
  value?: Version,
): Promise<void> {
  const file = snapshotPath(root, path);
  if (!value) {
    await rm(file, { force: true });
    return;
  }
  await mkdir(dirname(file), { recursive: true });
  const temp = file + "." + uid("restore");
  const { stdout } = await execFileAsync(gitBin(), ["cat-file", "blob", value.blob], {
    env: gitEnv(gitDir),
    encoding: "buffer",
    maxBuffer: GIT_MAX_BUFFER,
  });
  const handle = await open(temp, "wx", value.mode);
  try {
    await handle.writeFile(stdout);
    await handle.close();
    await chmod(temp, value.mode);
    await rename(temp, file);
  } catch (error) {
    await handle.close().catch(() => {});
    await rm(temp, { force: true }).catch(() => {});
    throw error;
  }
}
