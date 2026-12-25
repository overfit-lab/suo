import { localJob } from "./localJob.ts";
import {
  closeSync,
  constants,
  fstatSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  opendirSync,
  readFileSync,
  readSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { digest, ensure, uid } from "../storage/index.ts";
import {
  assertLocalPathAccessible,
  checkLocalAbsolute,
  checkLocalRelative,
  credentialPath,
  explicitLocalPath,
  resolveLocalPath,
} from "../policy/paths.ts";
import { HOST_LIMITS } from "./limits.ts";
import { locate } from "./paths.ts";
import {
  hostCapabilities,
  type Host,
  type HostEntry,
  type HostStat,
} from "./types.ts";
import { canonical, containsPath, inspectDirectory } from "../workspaces/paths.ts";

type PathKind = "file" | "directory" | "write";

function assertTargetKind(
  stat: ReturnType<typeof statSync>,
  rel: string,
  kind: PathKind,
) {
  ensure(stat, `Path does not exist: ${rel}`, 404);
  if (kind === "directory")
    ensure(stat.isDirectory(), `Path is not a directory: ${rel}`, 400);
  else ensure(stat.isFile(), `Only regular files are supported: ${rel}`, 403);
}

function checkedLocalPath(
  root: string,
  rel: string,
  kind: PathKind,
  create = false,
): string {
  const target = resolveLocalPath(root, rel);
  const realRoot = canonical(root);
  if (explicitLocalPath(rel)) {
    checkLocalAbsolute(target);
    const real = canonical(target);
    ensure(!credentialPath(real), `Credentials are not accessible: ${rel}`, 403);
    if (containsPath(root, target)) {
      ensure(
        containsPath(realRoot, real),
        `Symbolic link escapes the active workspace: ${rel}`,
        403,
      );
    }
    const stat = statSync(target, { throwIfNoEntry: false });
    if (kind === "write") {
      ensure(target !== root, "Cannot overwrite the workspace root directory", 403);
      if (stat) assertTargetKind(stat, rel, kind);
      else if (create) mkdirSync(dirname(target), { recursive: true });
      return target;
    }
    assertTargetKind(stat, rel, kind);
    return target;
  }

  const parts = checkLocalRelative(rel);
  if (!parts.length) {
    const stat = statSync(root, { throwIfNoEntry: false });
    assertTargetKind(stat, rel, "directory");
    ensure(kind !== "file", `Path is a directory, not a file: ${rel}`, 400);
    return root;
  }

  const realTarget = canonical(target);
  ensure(!credentialPath(realTarget), `Credentials are not accessible: ${rel}`, 403);
  ensure(
    containsPath(realRoot, realTarget),
    `Symbolic link escapes the active workspace: ${rel}`,
    403,
  );

  const info = statSync(target, { throwIfNoEntry: false });
  if (!info) {
    ensure(create, `Path does not exist: ${rel}`, 404);
    const parent = dirname(target);
    const realParent = canonical(parent);
    ensure(
      containsPath(realRoot, realParent),
      `Symbolic link escapes the active workspace: ${rel}`,
      403,
    );
    mkdirSync(parent, { recursive: true });
    return target;
  }
  assertTargetKind(info, rel, kind);
  return target;
}

function readBytes(path: string) {
  const fd = openSync(
    path,
    constants.O_RDONLY | (constants.O_NONBLOCK ?? 0),
  );
  try {
    const stat = fstatSync(fd);
    ensure(
      stat.isFile() && stat.size <= HOST_LIMITS.fileBytes,
      "Only regular files up to 2 MB are supported",
    );
    const data = readFileSync(fd);
    return {
      data: new Uint8Array(data),
      bytes: data.length,
      mtimeMs: stat.mtimeMs,
    };
  } finally {
    closeSync(fd);
  }
}

function read(path: string, limit?: number) {
  const fd = openSync(
    path,
    constants.O_RDONLY | (constants.O_NONBLOCK ?? 0),
  );
  try {
    const stat = fstatSync(fd);
    ensure(
      stat.isFile() && stat.size <= HOST_LIMITS.fileBytes,
      "Only regular text files up to 2 MB are supported",
    );
    const buffer = limit && stat.size > limit ? Buffer.alloc(limit) : undefined;
    const bytes = buffer
      ? buffer.subarray(0, readSync(fd, buffer))
      : readFileSync(fd);
    ensure(!bytes.includes(0), "Binary files are not supported");
    return {
      content: new TextDecoder("utf-8", {
        fatal: true,
        ignoreBOM: true,
      }).decode(bytes, { stream: !!buffer }),
      hash: digest(bytes),
      bytes: bytes.length,
      mode: stat.mode & 0o777,
    };
  } finally {
    closeSync(fd);
  }
}

function skillRoot(root: string, segments = [".agents", "skills"]) {
  let current = root;
  const realRoot = canonical(root);
  for (const name of segments) {
    current = join(current, name);
    const stat = statSync(current, { throwIfNoEntry: false });
    if (!stat?.isDirectory()) return;
  }
  if (!containsPath(realRoot, canonical(current))) return;
  return current;
}

export function localSkillRoot(root: string, segments: string[]) {
  return {
    async skillFolders() {
      const dir = skillRoot(root, segments);
      if (!dir) return [];
      return (await localHost.readdir(dir, "."))
        .filter((item) => item.folder)
        .map((item) => item.name);
    },
    async readSkill(rel: string, limit?: number) {
      const dir = skillRoot(root, segments);
      ensure(dir, "Skills directory is unavailable", 403);
      const path = await locate(localHost, dir, rel);
      ensure(skillRoot(root, segments) === dir, "Skills directory changed", 403);
      return read(path, limit).content;
    },
  };
}

export const localHost: Host = {
  kind: "local",
  capabilities: hostCapabilities(false),
  async inspect(folder) {
    checkLocalAbsolute(folder);
    const info = inspectDirectory(folder);
    checkLocalAbsolute(info.directory);
    ensure(
      dirname(info.directory) !== info.directory &&
        !containsPath(info.directory, realpathSync(homedir())),
      "This directory is protected; choose an independent working directory",
      403,
    );
    return info;
  },
  async lstat(root, rel): Promise<HostStat> {
    checkLocalRelative(rel);
    const full = resolveLocalPath(root, rel);
    const linfo = lstatSync(full, { throwIfNoEntry: false });
    if (!linfo) {
      return {
        exists: false,
        directory: false,
        file: false,
        symlink: false,
        nlink: 0,
        size: 0,
        mtimeMs: 0,
      };
    }
    const isLink = linfo.isSymbolicLink();
    const target = isLink ? statSync(full, { throwIfNoEntry: false }) : linfo;
    return {
      exists: true,
      directory: target?.isDirectory() ?? false,
      file: target?.isFile() ?? false,
      symlink: isLink,
      nlink: linfo.nlink,
      size: target?.size ?? linfo.size,
      mtimeMs: target?.mtimeMs ?? linfo.mtimeMs,
    };
  },
  async readText(root, rel) {
    const path = checkedLocalPath(root, rel, "file");
    return read(path);
  },
  async readBytes(root, rel) {
    const path = checkedLocalPath(root, rel, "file");
    return readBytes(path);
  },
  async skillFolders(root) {
    return localSkillRoot(root, [".agents", "skills"]).skillFolders();
  },
  async readSkill(root, rel, limit) {
    return localSkillRoot(root, [".agents", "skills"]).readSkill(rel, limit);
  },
  async writeText(root, rel, content, prior) {
    const bytes = Buffer.byteLength(content);
    ensure(
      bytes <= HOST_LIMITS.fileBytes && !content.includes("\0"),
      "File is too large or contains binary data",
    );
    const path = checkedLocalPath(root, rel, "write", true);
    const current = statSync(path, { throwIfNoEntry: false });
    if (prior)
      ensure(
        current?.isFile(),
        "Path does not exist or its type is not allowed",
        403,
      );
    else ensure(!current, "File already exists; read it first", 409);
    const options = {
      flag: "wx" as const,
      ...(prior?.mode !== undefined ? { mode: prior.mode } : {}),
      flush: true,
    };
    if (!prior && process.platform === "win32") {
      writeFileSync(path, content, options);
      return { hash: digest(content), bytes };
    }
    const tmp = join(dirname(path), "." + uid("suo"));
    writeFileSync(tmp, content, options);
    try {
      if (prior) {
        ensure(read(path).hash === prior.hash, "File changed; read it again", 409);
        renameSync(tmp, path);
      } else linkSync(tmp, path);
    } finally {
      rmSync(tmp, { force: true });
    }
    return { hash: digest(content), bytes };
  },
  async readdir(root, rel): Promise<HostEntry[]> {
    const path = checkedLocalPath(root, rel, "directory");
    const realRoot = canonical(root);
    const handle = opendirSync(path);
    const items: HostEntry[] = [];
    try {
      for (let item; (item = handle.readSync());) {
        if (item.isDirectory() || item.isFile()) {
          items.push({ name: item.name, folder: item.isDirectory() });
        } else if (item.isSymbolicLink()) {
          const full = join(path, item.name);
          const real = canonical(full);
          if (!containsPath(realRoot, real) || credentialPath(real)) continue;
          const info = statSync(full, { throwIfNoEntry: false });
          if (info?.isDirectory() || info?.isFile()) {
            items.push({ name: item.name, folder: info.isDirectory() });
          }
        }
      }
    } finally {
      handle.closeSync();
    }
    return items;
  },
  exec: localJob,
};

export { assertLocalPathAccessible };
