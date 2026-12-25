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

class TailOutputBuffer {
  private chunks: Buffer[] = [];
  private retainedBytes = 0;
  private dirty = false;
  private cached = "";
  private readonly maxTailBytes: number;

  constructor(maxTailBytes: number) {
    this.maxTailBytes = maxTailBytes;
  }

  push(chunk: Buffer) {
    if (!chunk.length) return;
    if (chunk.length >= this.maxTailBytes) {
      this.chunks = [chunk.subarray(chunk.length - this.maxTailBytes)];
      this.retainedBytes = this.chunks[0].length;
    } else {
      this.chunks.push(chunk);
      this.retainedBytes += chunk.length;
      while (this.retainedBytes > this.maxTailBytes && this.chunks.length > 1) {
        const overflow = this.retainedBytes - this.maxTailBytes;
        const head = this.chunks[0];
        if (head.length <= overflow) {
          this.chunks.shift();
          this.retainedBytes -= head.length;
        } else {
          this.chunks[0] = head.subarray(overflow);
          this.retainedBytes -= overflow;
        }
      }
    }
    this.dirty = true;
  }

  toString(): string {
    if (!this.dirty) return this.cached;
    const raw =
      this.chunks.length === 1 ? this.chunks[0] : Buffer.concat(this.chunks);
    // Advance past any truncated leading UTF-8 continuation bytes (0b10xxxxxx).
    let start = 0;
    while (start < raw.length && (raw[start] & 0b1100_0000) === 0b1000_0000) {
      start++;
    }
    this.cached = raw.subarray(start).toString("utf8");
    this.dirty = false;
    return this.cached;
  }
}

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
  const tail = new TailOutputBuffer(HOST_LIMITS.outputTailBytes);
  const state: HostJob["state"] = {
    status: "running",
    exitCode: null,
    get output() {
      return tail.toString();
    },
    set output(value: string) {
      tail.push(Buffer.from(value, "utf8"));
    },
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
  let size = 0;
  const append = (data: string | Uint8Array) => {
    const chunk = Buffer.from(data);
    size += chunk.length;
    if (size > HOST_LIMITS.outputBytes) {
      state.truncated = true;
      return stop("output_limit");
    }
    tail.push(chunk);
    state.truncated = size > HOST_LIMITS.outputTailBytes;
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
    env.exec = (cmd, options, ctx) =>
      exec(cmd, { ...options, spill: undefined }, ctx);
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
