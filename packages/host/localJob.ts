import { spawn } from "node:child_process";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { HOST_LIMITS } from "./limits.ts";
import { runPiShell } from "./piCoding.ts";
import {
  localExecution,
  sandboxInvocation,
  workspaceShell,
} from "./sandbox.ts";
import type { Host, HostJob } from "./types.ts";

function runUnix(
  root: string,
  argv: string[],
  signal: AbortSignal,
  append: (chunk: Buffer) => void,
) {
  return new Promise<number | null>((resolve, reject) => {
    const [program, ...args] = argv;
    const child = spawn(program, args, {
      cwd: root,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const kill = () => {
      if (!child.pid) return;
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    };
    signal.addEventListener("abort", kill, { once: true });
    child.stdout.on("data", append);
    child.stderr.on("data", append);
    child.once("error", reject);
    child.once("close", (code) => {
      signal.removeEventListener("abort", kill);
      kill();
      resolve(code);
    });
  });
}

export const localJob: Host["exec"] = (
  root,
  command,
  seconds,
  signal,
  policy = localExecution(),
) => {
  signal.throwIfAborted();
  const argv =
    policy.mode === "sandbox"
      ? sandboxInvocation(root, command, policy.git)
      : undefined;
  const state: HostJob["state"] = {
    status: "running",
    exitCode: null,
    output: "",
    truncated: false,
  };
  const controller = new AbortController();
  const stop = (reason: "timeout" | "output_limit" | "cancelled") => {
    if (state.status !== "running") return;
    state.status = reason;
    controller.abort();
  };
  const cancel = () => stop("cancelled");
  signal.addEventListener("abort", cancel, { once: true });
  const timer = setTimeout(() => stop("timeout"), seconds * 1000);
  let buffer = Buffer.alloc(0);
  let size = 0;
  const append = (data: string | Uint8Array) => {
    const chunk = Buffer.from(data);
    size += chunk.length;
    if (size > HOST_LIMITS.outputBytes) {
      state.truncated = true;
      return stop("output_limit");
    }
    buffer = Buffer.concat([buffer, chunk]).subarray(
      -HOST_LIMITS.outputTailBytes,
    );
    state.output = buffer.toString("utf8");
    state.truncated = size > buffer.length;
  };
  async function run() {
    const shell = workspaceShell(false);
    if (argv || shell === "bash")
      return runUnix(
        root,
        argv ?? ["bash", "--noprofile", "--norc", "-c", command],
        controller.signal,
        append,
      );
    const env = new NodeExecutionEnv({ cwd: root });
    const exec = env.exec.bind(env);
    env.exec = (command, options, ctx) =>
      exec(command, { ...options, spill: undefined }, ctx);
    const result = await runPiShell(
      shell,
      { command },
      env,
      controller.signal,
      append,
    );
    return result.exitCode;
  }
  const done = run()
    .then(
      (code) => {
        state.exitCode = code;
        if (state.status === "running")
          state.status = code === 0 ? "completed" : "failed";
      },
      (error) => {
        if (state.status !== "running") return;
        state.status = "failed";
        append(error instanceof Error ? error.message : String(error));
      },
    )
    .finally(() => {
      clearTimeout(timer);
      signal.removeEventListener("abort", cancel);
    });
  return { state, done, cancel };
};
