import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { z } from "zod";
import { ensure, uid, type Store } from "../storage/index.ts";
import type { Workspace } from "../permissions/directories.ts";
import { assertWritable } from "../permissions/projects.ts";
import type { Expose } from "./index.ts";

const command = z.string().trim().min(1).max(16000);
const timeout = z.number().int().min(1).max(300).default(60);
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
export function processTools(
  expose: Expose,
  store: Store,
  chat: string,
  signal: AbortSignal,
  project: Workspace,
  root: () => string,
  readOnly: boolean,
) {
  const jobs = new Map<string, Job>();
  const revoke = ({ ref }: { ref: string }) => {
    if (
      ref !== project.projectId &&
      ref !== chat &&
      ref !== "preferences" &&
      store.get(ref)?.kind !== "project"
    )
      return;
    try {
      root();
      if (!readOnly) assertWritable(store, chat, project);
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
    "从当前工作区运行 Bash 命令。background=true 时立即返回进程 ID，后台进程在本轮结束时终止。",
    { command, timeout, background: z.boolean().default(false) },
    async (a, active) => {
      const cwd = root();
      if (!readOnly) assertWritable(store, chat, project);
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
      shell: readOnly ? "read" : true,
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
