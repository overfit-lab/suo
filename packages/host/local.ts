import { invocation } from "./sandbox.ts";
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
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { dirname, join } from "node:path";
import { digest, ensure, Problem, uid } from "../storage/index.ts";
import { locate, resolveLocalPath } from "./paths.ts";
import type { Host, HostEntry, HostJob, HostStat } from "./types.ts";

function killTree(child: ChildProcess) {
  if (!child.pid) return;
  try {
    if (process.platform === "win32")
      spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
        windowsHide: true,
        timeout: 3000,
      });
    else process.kill(-child.pid, "SIGKILL");
  } catch {
    child.kill("SIGKILL");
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
      stat.isFile() && (!noFollow || stat.nlink === 1) && stat.size <= 2_000_000,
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
  async inspect(folder) {
    try {
      const directory = realpathSync(folder);
      const stat = statSync(directory, { bigint: true });
      ensure(stat.isDirectory(), "Choose a directory");
      return { directory, identity: `${stat.dev}:${stat.ino}` };
    } catch (error) {
      if (error instanceof Problem) throw error;
      throw new Problem("Check that the directory exists and is accessible");
    }
  },
  async lstat(root, rel): Promise<HostStat> {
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
        }
      : {
          exists: false,
          directory: false,
          file: false,
          symlink: false,
          nlink: 0,
        };
  },
  async readText(root, rel) {
    return read(resolveLocalPath(root, rel));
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
      bytes <= 2_000_000 && !content.includes("\0"),
      "File is too large or contains binary data",
    );
    const path = resolveLocalPath(root, rel);
    mkdirSync(dirname(path), { recursive: true });
    const tmp = join(dirname(path), "." + uid("suo"));
    writeFileSync(tmp, content, {
      flag: "wx",
      mode: prior?.mode ?? 0o600,
      flush: true,
    });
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
    const handle = opendirSync(resolveLocalPath(root, rel));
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
  exec(root, command, seconds, signal, isolated = false): HostJob {
    const [program, ...args] = invocation(root, command, isolated);
    const child = spawn(program, args, {
      cwd: root,
      detached: process.platform !== "win32",
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env },
    });
    const { promise, resolve } = Promise.withResolvers<void>();
    const state: HostJob["state"] = {
      status: "running",
      exitCode: null,
      output: "",
      truncated: false,
    };
    let buffer = Buffer.alloc(0);
    const cancel = () => {
      if (state.status !== "running") return;
      state.status = "cancelled";
      killTree(child);
    };
    signal.addEventListener("abort", cancel, { once: true });
    const timer = setTimeout(() => {
      if (state.status !== "running") return;
      state.status = "timeout";
      killTree(child);
    }, seconds * 1000);
    let size = 0;
    const append = (chunk: Buffer) => {
      size += chunk.length;
      if (size > 8_000_000) {
        if (state.status === "running") {
          state.status = "output_limit";
          killTree(child);
        }
        return;
      }
      buffer = Buffer.concat([buffer, chunk]).subarray(-65536);
      state.output = buffer.toString("utf8");
      state.truncated = size > buffer.length;
    };
    child.stdout!.on("data", append);
    child.stderr!.on("data", append);
    child.once("error", (err) => {
      state.status = "failed";
      append(Buffer.from(err.message));
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", cancel);
      state.exitCode = code;
      if (state.status === "running")
        state.status = code === 0 ? "completed" : "failed";
      if (process.platform !== "win32") killTree(child);
      resolve();
    });
    return { state, done: promise, cancel };
  },
};
