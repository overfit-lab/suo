import {
  sensitive,
  verifyWorkspace,
  type Workspace,
} from "../permissions/projects.ts";
import type { WorkspaceAccess } from "../contracts/index.ts";
import { checkProjectTargets } from "../permissions/mode.ts";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import {
  closeSync,
  constants,
  fstatSync,
  linkSync,
  lstatSync,
  openSync,
  opendirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { z } from "zod";
import { digest, ensure, uid, type Store } from "../storage/index.ts";
import type { Expose } from "./index.ts";

const file = z.string().min(1).max(1000);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const folder = file.default(".");
const command = z.string().trim().min(1).max(16000);
const timeout = z.number().int().min(1).max(300).default(60);
function locate(root: string, path: string, create = false) {
  ensure(
    path === "." || (!isAbsolute(path) && !/[:\x00-\x1f]/.test(path)),
    "只接受工作区相对路径",
  );
  if (path === ".") return root;
  const parts = path.split(/[\\/]/);
  let target = root;
  for (const [i, part] of parts.entries()) {
    ensure(
      part && !sensitive.test(part) && !/[. ]$/.test(part),
      "禁止访问隐藏路径或凭据",
      403,
    );
    target = join(target, part);
    const stat = lstatSync(target, { throwIfNoEntry: false });
    if (!stat && create && i === parts.length - 1) break;
    ensure(
      stat &&
        !stat.isSymbolicLink() &&
        (stat.isDirectory() || (stat.isFile() && stat.nlink === 1)),
      "路径不存在或类型不允许",
      403,
    );
  }
  return target;
}
function readText(path: string) {
  const fd = openSync(
    path,
    constants.O_RDONLY |
      (constants.O_NOFOLLOW ?? 0) |
      (constants.O_NONBLOCK ?? 0),
  );
  try {
    const stat = fstatSync(fd);
    ensure(
      stat.isFile() && stat.nlink === 1 && stat.size <= 2_000_000,
      "只支持 2 MB 以内的普通文本文件",
    );
    const bytes = readFileSync(fd);
    ensure(!bytes.includes(0), "不支持二进制文件");
    return {
      content: new TextDecoder("utf-8", {
        fatal: true,
        ignoreBOM: true,
      }).decode(bytes),
      hash: digest(bytes),
      mode: stat.mode & 0o777,
    };
  } finally {
    closeSync(fd);
  }
}
function save(
  path: string,
  content: string,
  prior?: ReturnType<typeof readText>,
) {
  ensure(
    Buffer.byteLength(content) <= 2_000_000 && !content.includes("\0"),
    "文件过大或包含二进制数据",
  );
  const tmp = join(dirname(path), "." + uid("suo"));
  writeFileSync(tmp, content, {
    flag: "wx",
    mode: prior?.mode ?? 0o600,
    flush: true,
  });
  try {
    if (prior) {
      ensure(readText(path).hash === prior.hash, "文件已变更，请重新读取", 409);
      renameSync(tmp, path);
    } else linkSync(tmp, path);
  } finally {
    rmSync(tmp, { force: true });
  }
  return { hash: digest(content), bytes: Buffer.byteLength(content) };
}
function* entries(
  root: string,
  path: string,
  deep: boolean,
): Generator<{ path: string; folder: boolean }> {
  const queue = [path];
  let budget = 5000;
  while (queue.length) {
    const dir = queue.shift()!;
    const handle = opendirSync(locate(root, dir));
    try {
      for (let item; (item = handle.readSync());) {
        ensure(--budget >= 0, "目录过大，请缩小查找范围");
        if (
          sensitive.test(item.name) ||
          /[\\:\x00-\x1f]|[. ]$/.test(item.name) ||
          !(item.isDirectory() || item.isFile())
        )
          continue;
        const child = dir === "." ? item.name : dir + "/" + item.name;
        if (deep && item.isDirectory() && item.name !== "node_modules")
          queue.push(child);
        yield { path: child, folder: item.isDirectory() };
      }
    } finally {
      handle.closeSync();
    }
  }
}

type Job = {
  child: ChildProcess;
  output: Buffer;
  truncated: boolean;
  status: string;
  exitCode: number | null;
  done: Promise<void>;
};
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
function launch(
  root: string,
  cmd: string,
  seconds: number,
  signal: AbortSignal,
): Job {
  const child = spawn("bash", ["--noprofile", "--norc", "-c", cmd], {
    cwd: root,
    detached: process.platform !== "win32",
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      PATH: process.env.PATH,
      LANG: "C.UTF-8",
      HOME: root,
      SystemRoot: process.env.SystemRoot,
    },
  });
  const { promise, resolve } = Promise.withResolvers<void>();
  const job: Job = {
    child,
    output: Buffer.alloc(0),
    truncated: false,
    status: "running",
    exitCode: null,
    done: promise,
  };
  const cancel = () => {
    job.status = "cancelled";
    killTree(child);
  };
  signal.addEventListener("abort", cancel, { once: true });
  const timer = setTimeout(() => {
    job.status = "timeout";
    killTree(child);
  }, seconds * 1000);
  let size = 0;
  const append = (chunk: Buffer) => {
    size += chunk.length;
    if (size > 8_000_000) {
      if (job.status === "running") {
        job.status = "output_limit";
        killTree(child);
      }
      return;
    }
    job.output = Buffer.concat([job.output, chunk]).subarray(-65536);
    job.truncated = size > job.output.length;
  };
  child.stdout!.on("data", append);
  child.stderr!.on("data", append);
  child.once("error", (err) => {
    job.status = "failed";
    append(Buffer.from(err.message));
  });
  child.once("close", (code) => {
    clearTimeout(timer);
    signal.removeEventListener("abort", cancel);
    job.exitCode = code;
    if (job.status === "running")
      job.status = code === 0 ? "completed" : "failed";
    if (process.platform !== "win32") killTree(child);
    resolve();
  });
  return job;
}
function report(id: string, job: Job) {
  const output = job.output.toString("utf8");
  return {
    id,
    status: job.status,
    exitCode: job.exitCode,
    output: output.slice(-14000),
    truncated: job.truncated || output.length > 14000,
  };
}
export function workspaceTools(
  expose: Expose,
  store: Store,
  chat: string,
  signal: AbortSignal,
  access: WorkspaceAccess,
  project: Workspace,
) {
  function root() {
    signal.throwIfAborted();
    return verifyWorkspace(store, chat, project);
  }
  const page = {
    path: folder,
    offset: z.number().int().min(0).max(5000).default(0),
  };
  for (const name of ["ls", "find", "grep"]) {
    expose(
      name,
      {
        ls: "列出工作区目录",
        find: "递归查找文件名包含指定文字的项目，跳过 node_modules 子目录",
        grep: "递归按字面量检索 UTF-8 文件，返回匹配行，跳过 node_modules 子目录",
      }[name]!,
      name === "ls" ? page : { ...page, query: z.string().min(1).max(300) },
      async (a, active) => {
        const base = root();
        const items = [];
        let skipped = 0,
          bytes = 0,
          offset = a.offset,
          scanned = 0;
        for (const entry of entries(base, a.path, name !== "ls")) {
          if (++scanned % 32 === 0) {
            await setImmediate(undefined, { signal: active });
            root();
          }
          if (name === "grep") {
            if (entry.folder) continue;
            let txt: string;
            try {
              txt = readText(locate(base, entry.path)).content;
            } catch {
              skipped++;
              continue;
            }
            bytes += Buffer.byteLength(txt);
            ensure(bytes <= 24_000_000, "文本过多，请缩小目录");
            let line = 0;
            for (const text of txt.split(/\r?\n/)) {
              line++;
              const match = text.indexOf(a.query);
              if (match === -1) continue;
              if (offset > 0) {
                offset--;
                continue;
              }
              items.push({
                path: entry.path,
                line,
                text: text.slice(Math.max(0, match - 60), match + 160),
              });
              if (items.length === 32) break;
            }
          } else if (name === "ls" || basename(entry.path).includes(a.query)) {
            if (offset > 0) {
              offset--;
              continue;
            }
            items.push(entry);
          }
          if (items.length === 32) break;
        }
        return {
          items,
          skipped,
          nextOffset: items.length === 32 ? a.offset + items.length : null,
        };
      },
      { read: true },
    );
  }
  expose(
    "read",
    "读取工作区 UTF-8 文件，返回全文哈希和下一段偏移",
    { path: file, offset: z.number().int().nonnegative().default(0) },
    (a) => {
      const { content, hash } = readText(locate(root(), a.path));
      const end = a.offset + 12000;
      return {
        text: content.slice(a.offset, end),
        hash,
        nextOffset: end < content.length ? end : null,
      };
    },
    { read: true },
  );
  if (access === "read") return;
  function writablePath(path: string, create = false) {
    const directory = root();
    const target = locate(directory, path, create);
    checkProjectTargets(store, directory, [target]);
    return target;
  }
  const writeApproval = {
    effect: "change" as const,
    approval: "修改项目目录中的文件",
    directory: project.directory,
  };
  expose(
    "write",
    "创建工作区文件，覆盖已有文件必须提交 read 返回的 hash",
    { path: file, content: z.string().max(200000), hash: hash.optional() },
    (a) => {
      const path = writablePath(a.path, true);
      if (!a.hash) {
        ensure(
          !lstatSync(path, { throwIfNoEntry: false }),
          "文件已存在，先读取并提供 hash",
        );
        return save(path, a.content);
      }
      const prior = readText(path);
      ensure(a.hash === prior.hash, "文件已变更，请重新读取", 409);
      return save(path, a.content, prior);
    },
    writeApproval,
  );
  expose(
    "edit",
    "用新文本替换文件中唯一一处匹配，需 read 返回的 hash",
    {
      path: file,
      hash,
      oldText: z.string().min(1).max(64000),
      newText: z.string().max(64000),
    },
    (a) => {
      const path = writablePath(a.path);
      const prior = readText(path);
      ensure(prior.hash === a.hash, "文件已变更，请重新读取", 409);
      const pos = prior.content.indexOf(a.oldText);
      ensure(
        pos !== -1 && prior.content.lastIndexOf(a.oldText) === pos,
        "原文必须恰好匹配一处",
      );
      return save(
        path,
        prior.content.slice(0, pos) +
          a.newText +
          prior.content.slice(pos + a.oldText.length),
        prior,
      );
    },
    writeApproval,
  );
  if (access !== "shell") return;
  const jobs = new Map<string, Job>();
  const revoke = ({ ref }: { ref: string }) => {
    if (ref !== project.projectId && ref !== chat) return;
    try {
      root();
      return;
    } catch {
      // The chat lost its directory grant while a process was running.
    }
    for (const job of jobs.values())
      if (job.status === "running") {
        job.status = "cancelled";
        killTree(job.child);
      }
    store.events.off("event", revoke);
  };

  expose(
    "bash",
    "从项目目录运行 Bash 命令；background=true 时立即返回进程 ID，后台进程在本次请求结束时终止。",
    { command, timeout, background: z.boolean().default(false) },
    async (a, active) => {
      const cwd = root();
      ensure(
        [...jobs.values()].filter((job) => job.status === "running").length < 4,
        "最多同时运行四个进程",
      );
      if (!jobs.size) {
        store.events.on("event", revoke);
        signal.addEventListener(
          "abort",
          () => store.events.off("event", revoke),
          { once: true },
        );
      }
      const id = uid("process");
      const job = launch(
        cwd,
        a.command,
        a.timeout,
        a.background ? signal : AbortSignal.any([signal, active]),
      );
      jobs.set(id, job);
      if (!a.background) await job.done;
      return report(id, job);
    },
    {
      approval: "请求运行命令",
      directory: project.directory,
      shell: true,
    },
  );
  expose(
    "process",
    "查看后台进程：list 列出本次请求的进程；status 读取输出；wait 最多等待 seconds 秒；stop 终止进程。status、wait、stop 需要 id。",
    {
      action: z.enum(["list", "status", "wait", "stop"]),
      id: z.string().optional().describe("进程 ID；status、wait、stop 时提供"),
      seconds: z
        .number()
        .int()
        .min(1)
        .max(60)
        .default(10)
        .describe("wait 的最长等待秒数"),
    },
    async (a) => {
      root();
      if (a.action === "list")
        return [...jobs].map(([id, job]) => ({
          id,
          status: job.status,
          exitCode: job.exitCode,
        }));
      const job = jobs.get(a.id);
      ensure(job, "当前运行没有此进程");
      if (a.action === "stop" && job.status === "running") {
        job.status = "cancelled";
        killTree(job.child);
        await job.done;
      }
      if (a.action === "wait" && job.status === "running") {
        let timer: NodeJS.Timeout | undefined;
        try {
          await Promise.race([
            job.done,
            new Promise((resolve) => {
              timer = setTimeout(resolve, a.seconds * 1000);
            }),
          ]);
        } finally {
          clearTimeout(timer);
        }
      }
      return report(a.id, job);
    },
  );
}
