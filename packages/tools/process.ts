import { ExecutionError } from "@earendil-works/pi-durable/env";
import type { Track } from "../permissions/snapshots.ts";
import { z } from "zod";
import { ensure, uid, type Store } from "../storage/index.ts";
import type { Workspace } from "../permissions/directories.ts";
import { assertWritable } from "../permissions/projects.ts";
import { createWorkspaceEnv } from "../host/env.ts";
import type { Host, HostJob } from "../host/types.ts";
import type { Expose } from "./index.ts";
import { runPiBash } from "./piCoding.ts";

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
  workspace: Workspace,
  open: () => Promise<{ host: Host; root: string }>,
  track: Track,
  readOnly: boolean,
) {
  const jobs = new Map<string, HostJob>();
  const foreground = new Set<AbortController>();
  let listening = false;

  const stopAll = () => {
    for (const job of jobs.values())
      if (job.state.status === "running") job.cancel();
    for (const ctrl of foreground) ctrl.abort();
  };
  const revoke = ({ ref }: { ref: string }) => {
    if (
      ref !== workspace.projectId &&
      ref !== chat &&
      store.get(ref)?.kind !== "project"
    )
      return;
    void (async () => {
      try {
        await open();
        if (!readOnly) assertWritable(store, chat, workspace);
        return;
      } catch {
        // The chat lost its directory grant while a process was running.
      }
      stopAll();
      store.events.off("event", revoke);
      listening = false;
    })();
  };
  const ensureRevokeListener = () => {
    if (listening) return;
    listening = true;
    store.events.on("event", revoke);
    signal.addEventListener(
      "abort",
      () => {
        store.events.off("event", revoke);
        listening = false;
      },
      { once: true },
    );
  };

  expose(
    "bash",
    "Run a Bash command in the workspace. background=true returns a process ID immediately; background processes end with this turn.",
    {
      command,
      timeout,
      background: z.boolean().default(false),
    },
    async (a, active, grant) => {
      const { host, root } = await open();
      if (!readOnly) assertWritable(store, chat, workspace);
      ensure(
        [...jobs.values()].filter((job) => job.state.status === "running")
          .length + foreground.size < 4,
        "At most four processes can run at once",
      );
      ensureRevokeListener();
      const finish = grant.effect === "read" ? undefined : track();

      if (!a.background) {
        const callAbort = new AbortController();
        const onAbort = () => callAbort.abort();
        signal.addEventListener("abort", onAbort, { once: true });
        active.addEventListener("abort", onAbort, { once: true });
        if (signal.aborted || active.aborted) callAbort.abort();
        foreground.add(callAbort);
        let completed = false;
        try {
          const env = createWorkspaceEnv(store, chat, workspace, host, root);
          const result = await runPiBash(
            { command: a.command, timeout: a.timeout },
            env,
            callAbort.signal,
          );
          completed = true;
          return result;
        } catch (error) {
          const isAbort =
            (error instanceof ExecutionError && error.code === "aborted") ||
            callAbort.signal.aborted;
          if (isAbort && !signal.aborted && active.aborted) {
            return {
              status: "cancelled" as const,
              exitCode: null,
              output: "",
              truncated: false,
            };
          }
          throw error;
        } finally {
          foreground.delete(callAbort);
          signal.removeEventListener("abort", onAbort);
          active.removeEventListener("abort", onAbort);
          finish?.(completed);
        }
      }

      const id = uid("process");
      let job: HostJob;
      try {
        job = host.exec(
          root,
          a.command,
          a.timeout,
          signal,
          workspace.copy?.git ?? workspace.isolated,
        );
      } catch (error) {
        finish?.(false);
        throw error;
      }
      if (finish) job.done = job.done.finally(finish);
      jobs.set(id, job);
      return report(id, job);
    },
    {
      approval: "请求运行命令",
      directory: workspace.directory,
      namespace: workspace.namespace,
      shell: readOnly ? "read" : true,
    },
  );
  expose(
    "process",
    "Manage background processes.",
    {
      action: z
        .enum(["list", "status", "wait", "stop"])
        .describe("list; status, wait or stop by id"),
      id: z.string().optional().describe("Process ID for status, wait or stop"),
      seconds: z
        .number()
        .int()
        .min(1)
        .max(60)
        .default(10)
        .describe("Max wait seconds"),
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
      ensure(job, "No such process in this run");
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
