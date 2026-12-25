import { sandboxInvocation, type ExecutionPolicy } from "./sandbox.ts";
import type { ChildProcess } from "node:child_process";
import { ensure, Problem, uid } from "../storage/index.ts";
import { sshConnectionError } from "./errors.ts";
import {
  hostCapabilities,
  type Host,
  type HostEntry,
  type HostFile,
  type HostJob,
  type HostStat,
} from "./types.ts";

type Pending = {
  resolve: (value: any) => void;
  reject: (error: Error) => void;
  timer?: NodeJS.Timeout;
};

export class RemoteConnection {
  proc: ChildProcess;
  alive = true;
  private pending = new Map<number, Pending>();
  private next = 1;
  private stderr = "";
  private buffer = "";
  onClose?: () => void;

  get busy() {
    return this.pending.size > 0;
  }

  constructor(proc: ChildProcess) {
    this.proc = proc;
    proc.stderr!.on("data", (chunk: Buffer) => {
      this.stderr = (this.stderr + chunk.toString("utf8")).slice(-4000);
    });
    proc
      .stdout!.setEncoding("utf8")
      .on("data", (chunk: string) => this.receive(chunk));
    proc.once("error", (error) =>
      this.fail(new Problem(`SSH connection failed: ${error.message}`)),
    );
    proc.once("close", (code) => {
      const error = sshConnectionError(this.stderr, code);
      this.alive = false;
      this.fail(error);
      this.onClose?.();
    });
    proc.stdin!.on("error", () => {});
  }

  private receive(chunk: string) {
    this.buffer += chunk;
    for (;;) {
      const index = this.buffer.indexOf("\n");
      if (index < 0) return;
      const line = this.buffer.slice(0, index).trim();
      this.buffer = this.buffer.slice(index + 1);
      if (!line) continue;
      let message: any;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      const pending = this.pending.get(message.id);
      if (!pending) continue;
      this.pending.delete(message.id);
      if (pending.timer) clearTimeout(pending.timer);
      if (message.error)
        pending.reject(
          new Problem(
            message.error.message || "Remote agent error",
            message.error.status || 400,
          ),
        );
      else pending.resolve(message.result);
    }
  }

  private fail(error: Error) {
    for (const pending of this.pending.values()) {
      if (pending.timer) clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }

  request(
    op: string,
    params: Record<string, unknown>,
    timeoutMs = 0,
  ): Promise<any> {
    if (!this.alive || this.proc.stdin?.destroyed)
      return Promise.reject(new Problem("SSH connection closed", 503));
    const id = this.next++;
    return new Promise((resolve, reject) => {
      const entry: Pending = { resolve, reject };
      if (timeoutMs)
        entry.timer = setTimeout(() => {
          if (!this.pending.delete(id)) return;
          reject(new Problem("SSH remote agent response timed out", 503));
        }, timeoutMs);
      this.pending.set(id, entry);
      try {
        this.proc.stdin!.write(JSON.stringify({ id, op, params }) + "\n");
      } catch (error) {
        this.pending.delete(id);
        reject(new Problem(`SSH connection failed: ${(error as Error).message}`));
      }
    });
  }

  close() {
    if (!this.alive) return;
    this.alive = false;
    this.fail(new Problem("SSH connection closed", 503));
    try {
      this.proc.stdin?.end();
    } catch {
      // Child stdin may already be closed during teardown.
    }
    try {
      this.proc.kill("SIGTERM");
    } catch {
      // Child process may already have exited.
    }
    setTimeout(() => {
      if (this.proc.exitCode === null) {
        try {
          this.proc.kill("SIGKILL");
        } catch {
          // Child process exited before SIGKILL fired.
        }
      }
    }, 500).unref();
  }
}

export class RemoteHost implements Host {
  readonly kind = "ssh" as const;
  readonly capabilities = hostCapabilities(true);
  connection: RemoteConnection;
  fingerprint: string;

  constructor(connection: RemoteConnection, fingerprint: string) {
    this.connection = connection;
    this.fingerprint = fingerprint;
  }

  async inspect(folder: string) {
    const info = await this.connection.request("inspect", { folder });
    return {
      directory: info.directory as string,
      identity: `${info.dev}:${info.ino}@${this.fingerprint}`,
    };
  }

  async lstat(root: string, rel: string): Promise<HostStat> {
    return this.connection.request("lstat", { root, rel });
  }

  async readText(root: string, rel: string): Promise<HostFile> {
    return this.connection.request("read", { root, rel });
  }

  async readBytes(root: string, rel: string) {
    const value = await this.connection.request("read_bytes", { root, rel });
    return {
      data: new Uint8Array(Buffer.from(String(value.data), "base64")),
      bytes: Number(value.bytes),
      mtimeMs: Number(value.mtimeMs),
    };
  }

  async skillFolders(root: string): Promise<string[]> {
    return this.connection.request("skill_folders", { root }, 10000);
  }

  async readSkill(root: string, rel: string, limit?: number): Promise<string> {
    return this.connection.request("read_skill", { root, rel, limit }, 10000);
  }

  async writeText(
    root: string,
    rel: string,
    content: string,
    prior?: Pick<HostFile, "hash" | "mode" | "bytes">,
  ) {
    return this.connection.request("write", {
      root,
      rel,
      content,
      prior: prior
        ? { hash: prior.hash, mode: prior.mode, bytes: prior.bytes }
        : null,
    });
  }

  async readdir(root: string, rel: string): Promise<HostEntry[]> {
    return this.connection.request("readdir", { root, rel });
  }

  exec(
    root: string,
    command: string,
    seconds: number,
    signal: AbortSignal,
    policy: ExecutionPolicy = { mode: "native" },
  ): HostJob {
    const token = uid("exec");
    const state: HostJob["state"] = {
      status: "running",
      exitCode: null,
      output: "",
      truncated: false,
    };
    const { promise, resolve } = Promise.withResolvers<void>();
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", cancel);
      resolve();
    };
    const cancel = () => {
      if (state.status !== "running") return;
      state.status = "cancelled";
      void this.connection.request("cancel", { token }).catch(() => {});
    };
    signal.addEventListener("abort", cancel, { once: true });
    this.connection
      .request("exec", {
        root,
        command,
        timeout: seconds,
        token,
        argv: policy.mode === "sandbox" ? sandboxInvocation(root, command, undefined, true) : undefined,
      })
      .then((result) => {
        state.status = result.status;
        state.exitCode = result.exitCode;
        state.output = result.output;
        state.truncated = !!result.truncated;
        finish();
      })
      .catch((error) => {
        if (state.status === "running") state.status = "failed";
        state.output += String((error as Error).message || error);
        finish();
      });
    return {
      state,
      done: promise,
      cancel,
    };
  }
}
