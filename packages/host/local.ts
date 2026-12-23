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
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { digest, ensure, uid } from "../storage/index.ts";
import {
  checkLocalAbsolute,
  checkLocalRelative,
  explicitLocalPath,
  resolveLocalPath,
} from "../policy/paths.ts";
import { HOST_LIMITS } from "./limits.ts";
import { locate } from "./paths.ts";
import { hostCapabilities, type Host, type HostEntry, type HostStat } from "./types.ts";
import { containsPath, inspectDirectory } from "../workspaces/paths.ts";

type PathKind = "file" | "directory" | "write";

function checkedLocalPath(
  root: string,
  rel: string,
  kind: PathKind,
  create = false,
): string {
  const target = resolveLocalPath(root, rel);
  if (explicitLocalPath(rel)) {
    checkLocalAbsolute(target);
    if (kind === "write") {
      ensure(
        target !== root && containsPath(root, target),
        "Only files inside the active workspace may be modified",
        403,
      );
      const stat = lstatSync(target, { throwIfNoEntry: false });
      if (stat)
        ensure(
          !stat.isSymbolicLink() && stat.isFile() && stat.nlink === 1,
          "Path does not exist or its type is not allowed",
          403,
        );
      else if (create) mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
      return target;
    }
    const stat = lstatSync(target, { throwIfNoEntry: false });
    ensure(
      stat && !stat.isSymbolicLink(),
      "Path does not exist or its type is not allowed",
      403,
    );
    if (kind === "directory") ensure(stat.isDirectory(), "Path does not exist or its type is not allowed", 403);
    else ensure(stat.isFile() && stat.nlink === 1, "Path does not exist or its type is not allowed", 403);
    return target;
  }
  const parts = checkLocalRelative(rel);
  if (!parts.length) {
    const stat = lstatSync(root, { throwIfNoEntry: false });
    ensure(
      stat && !stat.isSymbolicLink() && stat.isDirectory(),
      "Path does not exist or its type is not allowed",
      403,
    );
    ensure(kind !== "file", "Path does not exist or its type is not allowed", 403);
    return root;
  }
  let current = root;
  for (const [index, part] of parts.entries()) {
    current = join(current, part);
    const last = index === parts.length - 1;
    const stat = lstatSync(current, { throwIfNoEntry: false });
    if (!stat) {
      ensure(create, "Path does not exist or its type is not allowed", 403);
      if (last) return current;
      mkdirSync(current, { mode: 0o700 });
      continue;
    }
    ensure(
      !stat.isSymbolicLink(),
      "Path does not exist or its type is not allowed",
      403,
    );
    if (last) {
      if (kind === "directory")
        ensure(stat.isDirectory(), "Path does not exist or its type is not allowed", 403);
      else
        ensure(
          stat.isFile() && stat.nlink === 1,
          "Path does not exist or its type is not allowed",
          403,
        );
    } else ensure(stat.isDirectory(), "Path does not exist or its type is not allowed", 403);
  }
  return current;
}

function readBytes(path: string) {
  const fd = openSync(
    path,
    constants.O_RDONLY |
      (constants.O_NOFOLLOW ?? 0) |
      (constants.O_NONBLOCK ?? 0),
  );
  try {
    const stat = fstatSync(fd);
    ensure(
      stat.isFile() && stat.nlink === 1 && stat.size <= HOST_LIMITS.fileBytes,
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

function read(path: string, limit?: number, noFollow = false) {
  const fd = openSync(
    path,
    constants.O_RDONLY |
      (noFollow ? (constants.O_NOFOLLOW ?? 0) : 0) |
      (constants.O_NONBLOCK ?? 0),
  );
  try {
    const stat = fstatSync(fd);
    ensure(
      stat.isFile() && (!noFollow || stat.nlink === 1) && stat.size <= HOST_LIMITS.fileBytes,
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

// Only these two read operations can enter a skill tree.
function skillRoot(root: string, segments = [".agents", "skills"]) {
  for (const name of segments) {
    root = join(root, name);
    const stat = lstatSync(root, { throwIfNoEntry: false });
    if (!stat?.isDirectory() || stat.isSymbolicLink()) return;
  }
  return root;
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
      return read(path, limit, true).content;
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
    const stat = lstatSync(resolveLocalPath(root, rel), {
      throwIfNoEntry: false,
    });
    return stat
      ? {
          exists: true,
          directory: stat.isDirectory(),
          file: stat.isFile(),
          symlink: stat.isSymbolicLink(),
          nlink: stat.nlink,
          size: stat.size,
          mtimeMs: stat.mtimeMs,
        }
      : {
          exists: false,
          directory: false,
          file: false,
          symlink: false,
          nlink: 0,
          size: 0,
          mtimeMs: 0,
        };
  },
  async readText(root, rel) {
    const path = checkedLocalPath(root, rel, "file");
    return read(path, undefined, true);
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
    const current = lstatSync(path, { throwIfNoEntry: false });
    if (prior)
      ensure(
        current?.isFile() && current.nlink === 1,
        "Path does not exist or its type is not allowed",
        403,
      );
    else ensure(!current, "File already exists; read it first", 409);
    const options = {
      flag: "wx" as const,
      mode: prior?.mode ?? 0o600,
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
        ensure(
          read(path, undefined, true).hash === prior.hash,
          "File changed; read it again",
          409,
        );
        renameSync(tmp, path);
      } else linkSync(tmp, path);
    } finally {
      rmSync(tmp, { force: true });
    }
    return { hash: digest(content), bytes };
  },
  async readdir(root, rel): Promise<HostEntry[]> {
    const path = checkedLocalPath(root, rel, "directory");
    const handle = opendirSync(path);
    const items: HostEntry[] = [];
    try {
      for (let item; (item = handle.readSync());)
        if (item.isDirectory() || item.isFile())
          items.push({ name: item.name, folder: item.isDirectory() });
    } finally {
      handle.closeSync();
    }
    return items;
  },
  exec: localJob,
};
