import { z } from "zod";
import { ensure, uid, type Store } from "../storage/index.ts";
import type { Workspace } from "../permissions/directories.ts";
import { assertWritable } from "../permissions/projects.ts";
import type { Host, HostJob } from "../host/types.ts";
import type { Expose } from "./index.ts";

const command = z.string().trim().min(1).max(16000);
const timeout = z.number().int().min(1).max(300).default(60);

function report(id: string, job: HostJob) {
  const output = job.state.output;
  return {
    id,
    status: job.state.status,
    exitCode: job.state.exitCode,
    output: output.slice(-14000),
    truncated: job.state.truncated || output.length > 14000,
  };
}

export function processTools(
  expose: Expose,
  store: Store,
  chat: string,
  signal: AbortSignal,
  project: Workspace,
  open: () => Promise<{ host: Host; root: string }>,
  readOnly: boolean,
) {
  const jobs = new Map<string, HostJob>();
  const stopAll = () => {
    for (const job of jobs.values())
      if (job.state.status === "running") job.cancel();
  };
  const revoke = ({ ref }: { ref: string }) => {
    if (
      ref !== project.projectId &&
      ref !== chat &&
      ref !== "preferences" &&
      store.get(ref)?.kind !== "project"
    )
      return;
    void (async () => {
      try {
        await open();
        if (!readOnly) assertWritable(store, chat, project);
        return;
      } catch {
        // The chat lost its directory grant while a process was running.
      }
      stopAll();
      store.events.off("event", revoke);
    })();
  };

  expose(
    "bash",
    "从当前工作区运行 Bash 命令。background=true 时立即返回进程 ID，后台进程在本轮结束时终止。",
    { command, timeout, background: z.boolean().default(false) },
    async (a, active) => {
      const { host, root } = await open();
      if (!readOnly) assertWritable(store, chat, project);
      ensure(
        [...jobs.values()].filter((job) => job.state.status === "running")
          .length < 4,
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
      const job = host.exec(
        root,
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
      namespace: project.namespace,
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
      await open();
      if (a.action === "list")
        return [...jobs].map(([id, job]) => ({
          id,
          status: job.state.status,
          exitCode: job.state.exitCode,
        }));
      const job = jobs.get(a.id);
      ensure(job, "当前运行没有此进程");
      if (a.action === "stop" && job.state.status === "running") {
        job.cancel();
        await job.done;
      }
      if (a.action === "wait" && job.state.status === "running") {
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
