import {
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative } from "node:path";
import { ignoredFolders } from "../contracts/workspace.ts";
import { digest, ensure, type Store, uid } from "../storage/index.ts";
import { canonical, containsPath } from "../workspaces/paths.ts";
import {
  workspaceRef,
  Workspaces,
  type WorkspaceRef,
} from "../workspaces/index.ts";
import { credentialPath } from "./paths.ts";
import { SNAPSHOT_LIMITS } from "../host/limits.ts";
import type { Item } from "../contracts/index.ts";

type Version = { hash: string; mode: number; data: string };
type Change = { path: string; before?: Version; after?: string };
const ignored: Record<string, true> = Object.fromEntries(
  ignoredFolders.map((folder) => [folder, true]),
);

function excluded(path: string) {
  return path.split(/[\\/]/).some((part) => ignored[part]);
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

type ReadResult = Version | { skip: string };

// Ignored folders and credential paths are excluded from capture and restore.
// In strict mode (restore/rewind), file type, link and size failures throw with path details.
// In non-strict mode (capture for tracking), violations return a skip warning so writes proceed.
function inspectFile(
  root: string,
  path: string,
  strict: true,
): Version | undefined;
function inspectFile(
  root: string,
  path: string,
  strict: false,
): ReadResult | undefined;
function inspectFile(
  root: string,
  path: string,
  strict: boolean,
): ReadResult | undefined {
  const file = snapshotPath(root, path);
  const info = lstatSync(file, { throwIfNoEntry: false });
  if (!info) return;
  if (!info.isFile() || info.nlink !== 1) {
    const message = strict
      ? `Cannot snapshot ${path}: only regular files without hard links are supported`
      : `Skipped ${path}: only regular files without hard links can be snapshotted`;
    if (strict) ensure(false, message, 409);
    return { skip: message };
  }
  if (info.size > SNAPSHOT_LIMITS.fileBytes) {
    const message = strict
      ? `Cannot snapshot ${path}: file size (${info.size} bytes) exceeds the ${SNAPSHOT_LIMITS.fileBytes}-byte snapshot limit`
      : `Skipped ${path} (${info.size} bytes): exceeds ${SNAPSHOT_LIMITS.fileBytes}-byte snapshot limit`;
    if (strict) ensure(false, message, 409);
    return { skip: message };
  }
  const data = readFileSync(file);
  return {
    mode: info.mode & 0o777,
    hash: digest([info.mode & 0o777, digest(data)]),
    data: data.toString("base64"),
  };
}

function readFile(root: string, path: string) {
  return inspectFile(root, path, true);
}

function boundOwners(s: Store, namespace?: string) {
  return s
    .all("project")
    .filter(
      (project) =>
        project.binding &&
        project.directory &&
        (project.namespace ?? undefined) === namespace,
    )
    .sort((left, right) => String(right.directory).length - String(left.directory).length);
}

function capture(
  s: Store,
  workspace: WorkspaceRef,
  only?: string,
  { strict = false }: { strict?: boolean } = {},
): { files: Map<string, Version>; skipped: string[] } {
  const root = workspace.root;
  const versions = new Map<string, Version>();
  const skipped: string[] = [];
  const owners = boundOwners(s, workspace.namespace);
  const owner = (path: string) => owners.find((project) => containsPath(String(project.directory), path));
  let size = 0;
  let limitReached = false;
  function visit(path: string) {
    if (limitReached || credentialPath(path)) return;
    const version = strict
      ? inspectFile(root, path, true)
      : inspectFile(root, path, false);
    if (!version) return;
    if ("skip" in version) {
      skipped.push(version.skip);
      return;
    }
    if (
      size + version.data.length > SNAPSHOT_LIMITS.totalBase64Bytes ||
      versions.size >= SNAPSHOT_LIMITS.files
    ) {
      const message = `Directory exceeds the snapshot limit (${SNAPSHOT_LIMITS.files} files, ${SNAPSHOT_LIMITS.totalBase64Bytes} bytes); narrow the project scope`;
      if (strict) ensure(false, message, 413);
      if (!limitReached) skipped.push(message);
      limitReached = true;
      return;
    }
    size += version.data.length;
    versions.set(path, version);
  }
  function walk(dir: string) {
    if (limitReached) return;
    for (const file of readdirSync(dir, { withFileTypes: true })) {
      if (limitReached) return;
      if (ignored[file.name] || credentialPath(file.name)) continue;
      const path = join(dir, file.name);
      if (file.isDirectory()) {
        if (owner(path)?.directory !== path) walk(path);
      } else if (file.isFile()) visit(relative(root, path));
    }
  }
  if (only) visit(only);
  else walk(root);
  return { files: versions, skipped };
}

function diff(before: Map<string, Version>, after: Map<string, Version>) {
  const changes: Change[] = [];
  for (const path of new Set([...before.keys(), ...after.keys()])) {
    const prev = before.get(path);
    const next = after.get(path);
    if (prev?.hash !== next?.hash || prev?.mode !== next?.mode)
      changes.push({ path, before: prev, after: next?.hash });
  }
  return changes;
}

function writeFileVersion(root: string, path: string, value?: Version) {
  const file = snapshotPath(root, path);
  if (!value) {
    rmSync(file, { force: true });
    return;
  }
  mkdirSync(dirname(file), { recursive: true });
  const temp = file + "." + uid("restore");
  try {
    writeFileSync(temp, Buffer.from(value.data, "base64"), {
      mode: value.mode,
      flag: "wx",
    });
    renameSync(temp, file);
  } finally {
    rmSync(temp, { force: true });
  }
}

function apply(s: Store, rows: Item[]) {
  const pending = new Map<
    string,
    { root: string; path: string; current?: Version; value?: Version }
  >();
  const workspaces = new Workspaces(s);
  for (const row of rows) {
    const changes = (row.changes as Change[]).filter(
      ({ path }) => !excluded(path) && !credentialPath(path),
    );
    if (!changes.length) continue;
    const grant = row.grant as WorkspaceRef;
    const workspace = workspaces.require(grant.id);
    workspaces.verify(workspace);
    for (const { path, before, after } of changes) {
      const file = join(workspace.root, path);
      const entry = pending.get(file);
      const current = entry ? entry.value : readFile(workspace.root, path);
      ensure(
        current?.hash === after,
        `The file was modified by another operation; check ${path} first`,
        409,
      );
      pending.set(file, {
        root: workspace.root,
        path,
        current: entry ? entry.current : current,
        value: before,
      });
    }
  }
  const changed = [];
  try {
    for (const step of pending.values()) {
      writeFileVersion(step.root, step.path, step.value);
      changed.push(step);
    }
  } catch (error) {
    for (const step of changed.reverse())
      writeFileVersion(step.root, step.path, step.current);
    throw error;
  }
  return changed.length;
}

export function snapshotList(s: Store) {
  const rows = s.db
    .prepare(
      `SELECT snapshot.id, project.id AS projectId, snapshot.payload->>'created' AS created,
              snapshot.payload->>'revision' AS revision
       FROM items snapshot JOIN items project ON project.id=snapshot.payload->>'projectId'
       WHERE snapshot.kind='snapshot' AND project.kind='project'
         AND project.payload->>'binding'=snapshot.payload->>'$.grant.binding'
       ORDER BY snapshot.updated DESC`,
    )
    .all();
  return rows.map((value) => {
    const row = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
    return {
      id: String(row.id),
      projectId: String(row.projectId),
      created: Number(row.created),
      revision: Number(row.revision),
    };
  });
}

export function checkpoint(s: Store, conversationId: string, project: Item) {
  const workspaceRow = s.get(String(project.workspaceId ?? ""));
  ensure(workspaceRow?.kind === "workspace", "Select a connected local project");
  const grant = workspaceRef(workspaceRow);
  ensure(!grant.ssh, "Select a connected local directory");
  new Workspaces(s).verify(grant);
  const files = [...capture(s, grant, undefined, { strict: true }).files];
  return s.put("snapshot", {
    conversationId,
    projectId: project.id,
    workspaceId: grant.id,
    grant,
    files,
    title: project.title,
  });
}

export function restore(s: Store, row: Item) {
  const project = row.projectId ? s.get(String(row.projectId)) : undefined;
  ensure(
    project?.binding && project.binding === row.grant?.binding,
    "Snapshot authorization changed; confirm the project directory again",
    403,
  );
  const workspace = new Workspaces(s).require(String(row.workspaceId ?? row.grant?.id));
  ensure(!workspace.ssh, "Select a connected local directory");
  new Workspaces(s).verify(workspace);
  const current = capture(s, workspace, undefined, { strict: true }).files;
  const changes = diff(new Map(row.files), current);
  const backup = s.put("snapshot", {
    conversationId: row.conversationId,
    projectId: row.projectId,
    workspaceId: workspace.id,
    grant: workspace,
    files: [...current],
    title: row.title,
  });
  const count = apply(s, [{ ...row, changes }]);
  return { count, backup: backup.id };
}

type Observation = {
  scope: string;
  path?: string;
  files: Map<string, Version>;
};
const active = new WeakMap<Store, Set<Observation>>();

function synchronize(target: Observation, source: Observation) {
  if (target.scope !== source.scope) return;
  if (target.path && source.path && target.path !== source.path) return;
  const path = target.path ?? source.path;
  if (!path) {
    target.files = source.files;
    return;
  }
  const version = source.files.get(path);
  if (version) target.files.set(path, version);
  else target.files.delete(path);
}

type Finish = (completed?: boolean) => void;
export type Track = (
  path?: string,
  onWarning?: (warnings: string[]) => void,
) => Finish | undefined;

export function fileTracker(
  s: Store,
  conversationId: string,
  source: string | undefined,
  grant: WorkspaceRef,
): Track {
  const scope = JSON.stringify([
    conversationId,
    source,
    grant.root,
    grant.identity,
    grant.projectId,
    grant.binding,
  ]);
  const running = active.get(s) ?? new Set<Observation>();
  active.set(s, running);
  if (!source || grant.ssh) return () => undefined;
  return (path, onWarning) => {
    if (path && (excluded(path) || credentialPath(path))) return;
    const reported = new Set<string>();
    const emitWarnings = (warnings: string[]) => {
      if (!onWarning || !warnings.length) return;
      const fresh = warnings.filter((warning) => !reported.has(warning));
      if (!fresh.length) return;
      for (const warning of fresh) reported.add(warning);
      onWarning(fresh);
    };
    const observation: Observation = { scope, path, files: new Map() };
    const covered = [...running].some(
      (other) =>
        other.scope === scope && (!other.path || other.path === path),
    );
    if (!covered) {
      const captured = capture(s, grant, path, { strict: false });
      observation.files = captured.files;
      emitWarnings(captured.skipped);
    }
    for (const other of running) synchronize(observation, other);
    running.add(observation);
    return (completed = true) => {
      if (!running.delete(observation) || !completed) return;
      const captured = capture(s, grant, path, { strict: false });
      emitWarnings(captured.skipped);
      const files = captured.files;
      const changes = diff(observation.files, files);
      if (changes.length)
        s.put("fileChange", {
          conversationId,
          source,
          grant,
          changes,
          order: s.cursor() + 1,
        });
      for (const other of running) synchronize(other, { scope, path, files });
    };
  };
}

export function rewindFiles(
  s: Store,
  conversationId: string,
  removed: Set<string>,
) {
  const rows = s
    .all("fileChange", conversationId)
    .filter((row) => removed.has(row.source))
    .sort((left, right) => right.order - left.order);
  apply(s, rows);
  for (const row of rows) s.del(row.id);
}
