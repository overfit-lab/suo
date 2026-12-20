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
import { ignoredFolders } from "../contracts/workspace.ts";
const ignored = new Set(ignoredFolders);
function read(root: string, path: string) {
  const file = join(root, path);
  ensure(
    path &&
      relative(root, file) === path &&
      containsPath(root, file) &&
      canonical(file) === file,
    "请检查文件路径",
    409,
  );
  const info = lstatSync(file, { throwIfNoEntry: false });
  if (!info) return;
  ensure(
    info.isFile() && info.nlink === 1 && info.size <= 8 * 1024 * 1024,
    "请检查文件大小和类型",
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
      "目录超过快照容量，请缩小项目范围",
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
    const root = verifyWorkspace(s, row.chat, row.grant);
    const owner = projectLookup(s);
    for (const { path, before, after } of row.changes as Change[]) {
      const file = join(root, path);
      ensure(
        row.grant.copy || owner(file)?.id === row.grant.projectId,
        "文件所属项目已变化",
        409,
      );
      const entry = pending.get(file);
      const current = entry ? entry.value : read(root, path);
      ensure(
        current?.hash === after,
        `文件已被其他操作修改，请先核对 ${path}`,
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
  ensure(grant && !grant.ssh, "请选择已连接的本机目录");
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
  apply(s, [{ ...row, changes }]);
  return { count: changes.length, backup: backup.id };
}
export type Track = (path?: string) => (() => void) | undefined;

// Use the exact grant used for the write. Background jobs close the change set on exit.
export function fileTracker(
  s: Store,
  chat: string,
  source: string | undefined,
  grant: Workspace,
): Track {
  let notified = false;
  function reportGap() {
    if (notified) return;
    notified = true;
    s.inbox(
      chat,
      "部分文件需要手动核对",
      "文件大小、数量或访问权限超出了快照范围。回退这条消息时，请手动核对相关文件。",
      { source },
    );
  }
  return (path) => {
    if (!source || grant.ssh) return;
    let before: Map<string, Version>;
    try {
      before = capture(s, grant.directory, path);
    } catch {
      reportGap();
      return;
    }
    return () => {
      try {
        const root = verifyWorkspace(s, chat, grant);
        const changes = diff(before, capture(s, root, path));
        if (changes.length)
          s.put("fileChange", {
            chat,
            source,
            grant,
            changes,
            order: s.cursor() + 1,
          });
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
