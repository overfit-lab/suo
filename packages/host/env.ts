import { stat } from "node:fs/promises";
import { posix } from "node:path";
import type { Context } from "@earendil-works/chord/context";
import {
  ExecutionError,
  FileError,
  LineScanner,
  err,
  ok,
  type BinaryReader,
  type ExecutionEnv,
  type FileInfo,
  type Result,
  type ShellExecOptions,
  type ShellExecResult,
} from "@earendil-works/pi-durable/env";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { defaultProjectId } from "../contracts/project.ts";
import { checkWorkspaceGrowth } from "../permissions/defaultProject.ts";
import type { Workspace } from "../permissions/directories.ts";
import { checkProjectTargets } from "../permissions/mode.ts";
import { assertWritable } from "../permissions/projects.ts";
import type { Store } from "../storage/index.ts";
import { checkRelative, joined, locate } from "./paths.ts";
import type { GitView } from "./sandbox.ts";
import type { Host } from "./types.ts";

// Serialize default-project quota checks and writes per workspace root so
// concurrent write/edit calls cannot race past the configured quota.
const quotaLocks = new Map<string, Promise<void>>();
async function withQuotaLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = quotaLocks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = prev.then(() => current);
  quotaLocks.set(key, chained);
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (quotaLocks.get(key) === chained) quotaLocks.delete(key);
  }
}

async function runHostExec(
  host: Host,
  root: string,
  command: string | readonly string[],
  options: ShellExecOptions | undefined,
  ctx: Context,
  isolated: boolean | GitView,
): Promise<Result<ShellExecResult, ExecutionError>> {
  const cmd =
    typeof command === "string" ? command : command.map(String).join(" ");
  const timeout = options?.timeout ?? 300;
  const signal = ctx.abortSignal ?? new AbortController().signal;
  const job = host.exec(root, cmd, timeout, signal, isolated);
  await job.done;
  if (job.state.output && options?.onOutput) {
    options.onOutput(job.state.output, ctx, { stream: "stdout" });
  }
  if (job.state.status === "timeout") {
    return err(new ExecutionError("timeout", `Command timed out after ${timeout} seconds`));
  }
  if (job.state.status === "cancelled") {
    return err(new ExecutionError("aborted", "Command aborted"));
  }
  return ok({ exitCode: job.state.exitCode ?? 1 });
}

function createLocalWorkspaceEnv(
  store: Store,
  chat: string,
  workspace: Workspace,
  host: Host,
  root: string,
): ExecutionEnv {
  const base = new NodeExecutionEnv({ cwd: root });
  const isolated = workspace.copy?.git ?? workspace.isolated ?? false;
  const enforcedQuota =
    workspace.projectId === defaultProjectId && !workspace.copy;

  const overrides: Partial<ExecutionEnv> = {
    async writeFile(
      path: string,
      content: string | Uint8Array,
      ctx: Context,
    ): Promise<Result<void, FileError>> {
      assertWritable(store, chat, workspace);
      checkProjectTargets(store, root, [path], workspace.namespace);
      if (!enforcedQuota) return base.writeFile(path, content, ctx);
      const newBytes =
        typeof content === "string"
          ? Buffer.byteLength(content)
          : content.byteLength;
      return withQuotaLock(workspace.directory, async () => {
        let prevBytes = 0;
        try {
          prevBytes = (await stat(path)).size;
        } catch {
          prevBytes = 0;
        }
        checkWorkspaceGrowth(store, workspace, newBytes - prevBytes);
        return base.writeFile(path, content, ctx);
      });
    },
    async exec(
      command: string | readonly string[],
      options: ShellExecOptions | undefined,
      ctx: Context,
    ): Promise<Result<ShellExecResult, ExecutionError>> {
      if (!isolated) return base.exec(command, options, ctx);
      return runHostExec(host, root, command, options, ctx, isolated);
    },
  };

  return new Proxy(base, {
    get(target, prop) {
      if (prop in overrides) {
        return overrides[prop as keyof ExecutionEnv];
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
    set(target, prop, value) {
      return Reflect.set(target, prop, value, target);
    },
  });
}

function createRemoteWorkspaceEnv(
  store: Store,
  chat: string,
  workspace: Workspace,
  host: Host,
  root: string,
): ExecutionEnv {
  const normalizedRoot = root.replace(/\/+$/, "");
  const toRel = (absOrRel: string) => {
    if (absOrRel === normalizedRoot || absOrRel === root) return ".";
    if (absOrRel.startsWith(normalizedRoot + "/")) {
      return absOrRel.slice(normalizedRoot.length + 1);
    }
    return absOrRel;
  };
  const unsupported = <T>(path?: string): Promise<Result<T, FileError>> =>
    Promise.resolve(
      err(new FileError("not_supported", "Not supported on SSH workspace", path)),
    );
  const isolated = workspace.copy?.git ?? workspace.isolated ?? false;

  const env: ExecutionEnv = {
    id: `ssh:${workspace.identity}`,
    cwd: root,
    async absolutePath(path) {
      const rel = toRel(path);
      checkRelative(rel);
      return ok(joined(root, rel));
    },
    async joinPath(parts) {
      return ok(posix.join(...parts));
    },
    async exists(absPath) {
      try {
        const info = await host.lstat(root, toRel(absPath));
        return ok(info.exists);
      } catch {
        return ok(false);
      }
    },
    async fileInfo(absPath): Promise<Result<FileInfo, FileError>> {
      const rel = toRel(absPath);
      await locate(host, root, rel, false);
      const info = await host.lstat(root, rel);
      return ok({
        name: posix.basename(absPath),
        path: absPath,
        kind: info.directory ? "directory" : "file",
        size: 0,
        mtimeMs: 0,
      });
    },
    async readTextFile(absPath) {
      const rel = toRel(absPath);
      await locate(host, root, rel, false);
      const file = await host.readText(root, rel);
      return ok(file.content);
    },
    async openBinaryReader(absPath): Promise<Result<BinaryReader, FileError>> {
      const rel = toRel(absPath);
      await locate(host, root, rel, false);
      const file = await host.readText(root, rel);
      const data = Buffer.from(file.content, "utf8");
      const info: FileInfo = {
        name: posix.basename(absPath),
        path: absPath,
        kind: "file",
        size: data.byteLength,
        mtimeMs: 0,
      };
      return ok({
        info: async () => ok(info),
        read: async (offset, length) =>
          ok(data.subarray(offset, offset + length)),
        scanLines: async ({ startLine, endLine }) => {
          const scanner = new LineScanner(startLine, endLine);
          scanner.push(data);
          return ok(scanner.finish());
        },
        close: async () => {},
      });
    },
    async writeFile(absPath, content) {
      assertWritable(store, chat, workspace);
      const rel = toRel(absPath);
      const target = await locate(host, root, rel, true);
      checkProjectTargets(store, root, [target], workspace.namespace);
      const text =
        typeof content === "string"
          ? content
          : Buffer.from(content).toString("utf8");
      const existing = await host.lstat(root, rel);
      const prior = existing.exists ? await host.readText(root, rel) : undefined;
      await host.writeText(root, rel, text, prior);
      return ok(undefined);
    },
    exec(command, options, ctx) {
      return runHostExec(host, root, command, options, ctx, isolated);
    },
    openTextLineReader: (path) => unsupported(path),
    readTextLines: (path) => unsupported(path),
    readBinaryFile: (path) => unsupported(path),
    appendFile: (path) => unsupported(path),
    truncateFile: (path) => unsupported(path),
    flushFile: (path) => unsupported(path),
    flushDir: (path) => unsupported(path),
    renameFile: (sourcePath) => unsupported(sourcePath),
    listDir: (path) => unsupported(path),
    openDirReader: (path) => unsupported(path),
    watch: () => unsupported(),
    canonicalPath: async (path) => ok(path),
    createDir: (path) => unsupported(path),
    remove: (path) => unsupported(path),
    createTempDir: () => unsupported(),
    createTempFile: () => unsupported(),
    cleanup: async () => {},
  };
  return env;
}

export function createWorkspaceEnv(
  store: Store,
  chat: string,
  workspace: Workspace,
  host: Host,
  root: string,
): ExecutionEnv {
  return workspace.ssh
    ? createRemoteWorkspaceEnv(store, chat, workspace, host, root)
    : createLocalWorkspaceEnv(store, chat, workspace, host, root);
}
