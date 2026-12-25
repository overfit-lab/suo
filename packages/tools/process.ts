import { mainConversationId } from "../contracts/conversation.ts";
import { ExecutionError } from "@earendil-works/pi-durable/env";
import type { Track } from "../workspaces/snapshots.ts";
import { z } from "zod";
import { ensure, uid } from "../storage/index.ts";
import type { WorkspaceRef } from "../contracts/workspace.ts";
import { createWorkspaceEnv } from "../host/env.ts";
import { isFullAccess } from "../policy/engine.ts";
import type { Host, HostJob } from "../host/types.ts";
import type { Expose } from "./index.ts";
import { runPiShell } from "../host/piCoding.ts";
import { localExecution, workspaceShell } from "../host/sandbox.ts";
import type { ToolHost } from "./types.ts";
import type { RunContext } from "../contracts/run.ts";

const command = z.string().trim().min(1).max(16000);
const timeout = z.number().int().min(1).max(300).default(60);

function report(id: string, job: HostJob) {
  return {
    id,
    status: job.state.status,
    exitCode: job.state.exitCode,
    truncated: job.state.truncated,
    output: job.state.output,
  };
}

export function processTools(
  expose: Expose,
  work: ToolHost,
  run: RunContext,
  turnSignal: AbortSignal,
  open: () => Promise<{ host: Host; root: string }>,
  track: Track | undefined,
  attachGuide?: (
    result: unknown,
    command: string,
    active: AbortSignal,
  ) => Promise<unknown>,
) {
  const workspace = run.workspace as WorkspaceRef;
  const shell = workspaceShell(!!workspace.ssh);
  const conversationId = run.conversationId ?? mainConversationId;
  const jobs = new Map<string, HostJob>();
  const foreground = new Set<AbortController>();
  let listening = false;

  const hasActiveProcesses = () =>
    foreground.size > 0 ||
    [...jobs.values()].some((job) => job.state.status === "running");

  const detachRevokeListener = () => {
    if (!listening) return;
    work.s.events.off("event", revoke);
    listening = false;
  };

  const maybeDetachRevokeListener = () => {
    if (!hasActiveProcesses()) detachRevokeListener();
  };

  const stopAll = () => {
    for (const job of jobs.values())
      if (job.state.status === "running") job.cancel();
    for (const ctrl of foreground) ctrl.abort();
    detachRevokeListener();
  };

  const revoke = (event: { ref?: string }) => {
    if (event.ref !== workspace.projectId && event.ref !== conversationId)
      return;
    void (async () => {
      try {
        await open();
        work.workspaces.verify(workspace);
        if (workspace.projectId)
          ensure(
            work.s.get(workspace.projectId)?.binding === workspace.binding,
            "Project authorization changed",
            403,
          );
        return;
      } catch {
        // Workspace authorization changed while a process was running.
      }
      stopAll();
    })();
  };

  const ensureRevokeListener = () => {
    if (listening) return;
    listening = true;
    work.s.events.on("event", revoke);
  };

  turnSignal.addEventListener("abort", stopAll, { once: true });

  expose(
    shell,
    `Run a ${shell === "powershell" ? "PowerShell" : "Bash"} command in the workspace. background=true returns a process ID immediately; background processes end with this turn.`,
    {
      command,
      timeout,
      background: z.boolean().default(false),
    },
    async (a, active, grant) => {
      const { host, root } = await open();
      ensure(
        [...jobs.values()].filter((job) => job.state.status === "running")
          .length +
          foreground.size <
          4,
        "At most four processes can run at once",
      );
      ensureRevokeListener();
      const finish = grant.effect === "read" ? undefined : await track?.();
      if (!a.background) {
        const callAbort = new AbortController();
        const onAbort = () => callAbort.abort();
        active.addEventListener("abort", onAbort, { once: true });
        if (active.aborted) callAbort.abort();
        foreground.add(callAbort);
        let finished = false;
        try {
          const env = createWorkspaceEnv(work.s, workspace, host, root, {
            fullAccess: isFullAccess(run),
          });
          const result = await runPiShell(
            shell,
            { command: a.command, timeout: a.timeout },
            env,
            callAbort.signal,
          );
          finished = true;
          await finish?.(true);
          return attachGuide ? attachGuide(result, a.command, active) : result;
        } catch (error) {
          const isAbort =
            (error instanceof ExecutionError && error.code === "aborted") ||
            callAbort.signal.aborted;
          if (isAbort) {
            return {
              status: "cancelled" as const,
              exitCode: null,
              truncated: false,
              output: "",
            };
          }
          throw error;
        } finally {
          foreground.delete(callAbort);
          active.removeEventListener("abort", onAbort);
          if (!finished) await finish?.(false);
          maybeDetachRevokeListener();
        }
      }
      const id = uid("process");
      let job: HostJob;
      try {
        job = host.exec(
          root,
          a.command,
          a.timeout,
          active,
          workspace.ssh ? { mode: "native" } : localExecution(workspace.git),
        );
      } catch (error) {
        await finish?.(false);
        maybeDetachRevokeListener();
        throw error;
      }
      job.done = job.done
        .finally(() => finish?.(true))
        .finally(maybeDetachRevokeListener);
      jobs.set(id, job);
      return report(id, job);
    },
    { approval: "请求运行命令" },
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
            new Promise<void>((resolve) => {
              timer = setTimeout(resolve, a.seconds * 1000);
            }),
          ]);
        } finally {
          clearTimeout(timer);
        }
      }
      return report(a.id, job);
    },
    {
      effect: (a) => (a.action === "stop" ? "change" : "read"),
    },
  );
}
