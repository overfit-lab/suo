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
import { canonical, containsPath, type Workspace } from "./directories.ts";
import {
  projectLookup,
  projectWorkspace,
  verifyWorkspace,
} from "./projects.ts";
import { credentialPath } from "./effects.ts";
import type { Item } from "../contracts/index.ts";

type Version = { hash: string; mode: number; data: string };
type Change = { path: string; before?: Version; after?: string };
const ignored = new Set(ignoredFolders);
function excluded(path: string) {
  return path.split(/[\\/]/).some((part) => ignored.has(part));
}
function read(root: string, path: string) {
  const file = join(root, path);
  ensure(
    path &&
      relative(root, file) === path &&
      containsPath(root, file) &&
      canonical(file) === file,
    "Check the file path",
    409,
  );
  const info = lstatSync(file, { throwIfNoEntry: false });
  if (!info) return;
  ensure(
    info.isFile() && info.nlink === 1 && info.size <= 8 * 1024 * 1024,
    "Check the file size and type",
    409,
  );
  const data = readFileSync(file);
  return {
    mode: info.mode & 0o777,
    hash: digest([info.mode & 0o777, digest(data)]),
    data: data.toString("base64"),
  };
}
function capture(s: Store, root: string, only?: string) {
  const versions = new Map<string, Version>();
  let size = 0;
  const owner = projectLookup(s);
  function visit(path: string) {
    if (credentialPath(path)) return;
    const version = read(root, path);
    if (!version) return;
    size += version.data.length;
    ensure(
      size <= 90_000_000 && versions.size < 20000,
      "Directory exceeds the snapshot limit; narrow the project scope",
      413,
    );
    versions.set(path, version);
  }
  function walk(dir: string) {
    for (const file of readdirSync(dir, { withFileTypes: true })) {
      if (ignored.has(file.name) || credentialPath(file.name)) continue;
      const path = join(dir, file.name);
      if (file.isDirectory()) {
        if (owner(path)?.directory !== path) walk(path);
      } else if (file.isFile()) visit(relative(root, path));
    }
  }
  if (only) visit(only);
  else walk(root);
  return versions;
}
function diff(before: Map<string, Version>, after: Map<string, Version>) {
  const changes: Change[] = [];
  for (const path of new Set([...before.keys(), ...after.keys()])) {
    const prev = before.get(path),
      next = after.get(path);
    if (prev?.hash !== next?.hash || prev?.mode !== next?.mode)
      changes.push({ path, before: prev, after: next?.hash });
  }
  return changes;
}
function write(root: string, path: string, value?: Version) {
  const file = join(root, path);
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
  for (const row of rows) {
    const changes = (row.changes as Change[]).filter(
      ({ path }) => !excluded(path),
    );
    if (!changes.length) continue;
    const root = verifyWorkspace(s, row.chat, row.grant);
    const owner = projectLookup(s);
    for (const { path, before, after } of changes) {
      const file = join(root, path);
      ensure(
        row.grant.copy || owner(file)?.id === row.grant.projectId,
        "The project that owns the file changed",
        409,
      );
      const entry = pending.get(file);
      const current = entry ? entry.value : read(root, path);
      ensure(
        current?.hash === after,
        `The file was modified by another operation; check ${path} first`,
        409,
      );
      pending.set(file, {
        root,
        path,
        current: entry ? entry.current : current,
        value: before,
      });
    }
  }
  const changed = [];
  try {
    for (const step of pending.values()) {
      write(step.root, step.path, step.value);
      changed.push(step);
    }
  } catch (error) {
    for (const step of changed.reverse())
      write(step.root, step.path, step.current);
    throw error;
  }
  return changed.length;
}
export function snapshotList(s: Store) {
  return s.db
    .prepare(
      `SELECT snapshot.id, project.id AS projectId, snapshot.payload->>'created' AS created,
              snapshot.payload->>'revision' AS revision
       FROM items snapshot JOIN items project ON project.id=snapshot.payload->>'projectId'
       WHERE snapshot.kind='snapshot' AND project.kind='project'
         AND project.payload->>'binding'=snapshot.payload->>'$.grant.binding'
       ORDER BY snapshot.updated DESC`,
    )
    .all()
    .map(({ id, projectId, created, revision }) => ({
      id: String(id),
      projectId: String(projectId),
      created: Number(created),
      revision: Number(revision),
    }));
}
export function checkpoint(s: Store, chat: string, project: Item) {
  const grant = projectWorkspace(project);
  ensure(grant && !grant.ssh, "Select a connected local directory");
  const root = verifyWorkspace(s, chat, grant);
  const files = [...capture(s, root)];
  return s.put("snapshot", {
    chat,
    projectId: project.id,
    grant,
    files,
    title: project.title,
  });
}
export function restore(s: Store, row: Item) {
  const root = verifyWorkspace(s, row.chat, row.grant);
  const current = capture(s, root);
  const changes = diff(new Map(row.files), current);
  const backup = s.put("snapshot", {
    chat: row.chat,
    projectId: row.projectId,
    grant: row.grant,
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
export type Track = (path?: string) => Finish | undefined;

// Use the exact grant used for the write. Background jobs close the change set on exit.
export function fileTracker(
  s: Store,
  chat: string,
  source: string | undefined,
  grant: Workspace,
): Track {
  const scope = JSON.stringify([
    chat,
    source,
    grant.directory,
    grant.identity,
    grant.projectId,
    grant.binding,
    grant.copy?.ownerId,
  ]);
  const running = active.get(s) ?? new Set<Observation>();
  active.set(s, running);
  let notified = false;
  function reportGap() {
    if (notified) return;
    notified = true;
    s.inbox(
      chat,
      "Some files need manual review",
      "File size, count or access permissions are outside the snapshot range. Review the affected files manually when rewinding this message.",
      { source },
    );
  }
  return (path) => {
    if (!source || grant.ssh || (path && excluded(path))) return;
    const observation: Observation = { scope, path, files: new Map() };
    try {
      const covered = [...running].some(
        (other) =>
          other.scope === scope && (!other.path || other.path === path),
      );
      if (!covered) observation.files = capture(s, grant.directory, path);
      for (const other of running) synchronize(observation, other);
      running.add(observation);
    } catch {
      reportGap();
      return;
    }
    return (completed = true) => {
      if (!running.delete(observation) || !completed) return;
      try {
        const root = verifyWorkspace(s, chat, grant);
        const files = capture(s, root, path);
        const changes = diff(observation.files, files);
        if (changes.length)
          s.put("fileChange", {
            chat,
            source,
            grant,
            changes,
            order: s.cursor() + 1,
          });
        for (const other of running) synchronize(other, { scope, path, files });
      } catch {
        reportGap();
      }
    };
  };
}
export function rewindFiles(s: Store, chat: string, removed: Set<string>) {
  const rows = s
    .all("fileChange", chat)
    .filter((r) => removed.has(r.source))
    .sort((a, b) => b.order - a.order);
  apply(s, rows);
  for (const row of rows) s.del(row.id);
}
