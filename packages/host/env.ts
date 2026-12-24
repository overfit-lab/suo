import { lstatSync } from "node:fs";
import { stat } from "node:fs/promises";
import { posix, relative } from "node:path";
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
import { checkWorkspaceGrowth } from "../projects/index.ts";
import { ensure, type Store } from "../storage/index.ts";
import type { WorkspaceRef } from "../workspaces/types.ts";
import { canonical, containsPath } from "../workspaces/paths.ts";
import {
  assertLocalPathAccessible,
  checkRelative,
  checkLocalRelative,
  explicitLocalPath,
  credentialPath,
  pathHasSensitiveSegment,
  resolveLocalPath,
} from "../policy/paths.ts";
import { localExecution, type ExecutionPolicy } from "./sandbox.ts";
import { HOST_LIMITS } from "./limits.ts";
import { joined, locate } from "./paths.ts";
import type { Host } from "./types.ts";

const quotaLocks = new Map<string, Promise<void>>();
async function withQuotaLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const previous = quotaLocks.get(key) ?? Promise.resolve();
  const { promise, resolve } = Promise.withResolvers<void>();
  const chained = previous.then(() => promise);
  quotaLocks.set(key, chained);
  await previous;
  try {
    return await fn();
  } finally {
    resolve();
    if (quotaLocks.get(key) === chained) quotaLocks.delete(key);
  }
}

async function runHostExec(
  host: Host,
  root: string,
  command: string | readonly string[],
  options: ShellExecOptions | undefined,
  ctx: Context,
  policy: ExecutionPolicy,
): Promise<Result<ShellExecResult, ExecutionError>> {
  ensure(typeof command === "string", "Expected a Bash command");
  const timeout = options?.timeout ?? 300;
  const signal = ctx.abortSignal ?? new AbortController().signal;
  const job = host.exec(root, command, timeout, signal, policy);
  await job.done;
  if (job.state.output && options?.onOutput)
    options.onOutput(job.state.output, ctx, { stream: "stdout" });
  if (job.state.status === "timeout")
    return err(new ExecutionError("timeout", `Command timed out after ${timeout} seconds`));
  if (job.state.status === "cancelled")
    return err(new ExecutionError("aborted", "Command aborted"));
  return ok({ exitCode: job.state.exitCode ?? 1 });
}

function assertHidden(path: string) {
  ensure(
    !credentialPath(path) && !pathHasSensitiveSegment(path),
    "Hidden paths and credentials are not accessible",
    403,
  );
}

function checkLocalInput(home: string, root: string, path: string) {
  if (!explicitLocalPath(path)) checkLocalRelative(path);
  const target = resolveLocalPath(root, path);
  assertHidden(containsPath(root, target) ? relative(root, target) : target);
  assertLocalPathAccessible(home, root, target, canonical(target));
  return target;
}

function localReadPath(
  home: string,
  root: string,
  path: string,
  limitSize = true,
) {
  const target = checkLocalInput(home, root, path);
  const info = lstatSync(target, { throwIfNoEntry: false });
  if (!info) return target;
  ensure(!info.isSymbolicLink(), `Symbolic links are not accessible: ${path}`, 403);
  if (!info.isDirectory()) {
    ensure(
      info.isFile() && info.nlink === 1,
      `Only regular files without hard links are supported: ${path}`,
      403,
    );
    ensure(
      !limitSize || info.size <= HOST_LIMITS.fileBytes,
      `File exceeds the ${HOST_LIMITS.fileBytes}-byte limit: ${path}`,
      403,
    );
  }
  return target;
}

function localWritePath(home: string, root: string, path: string) {
  const target = checkLocalInput(home, root, path);
  const info = lstatSync(target, { throwIfNoEntry: false });
  if (info) {
    ensure(!info.isSymbolicLink(), `Symbolic links cannot be modified: ${path}`, 403);
    ensure(
      info.isFile() && info.nlink === 1,
      `Only regular files without hard links can be modified: ${path}`,
      403,
    );
  }
  return target;
}

function createLocalWorkspaceEnv(
  store: Store,
  workspace: WorkspaceRef,
  host: Host,
  root: string,
): ExecutionEnv {
  const base = new NodeExecutionEnv({ cwd: root });
  const enforcedQuota =
    workspace.projectId === defaultProjectId && !workspace.isolated;
  const overrides: Partial<ExecutionEnv> = {
    async exists(path, context) {
      try {
        checkLocalInput(store.home, root, path);
      } catch (error) {
        return err(
          new FileError(
            "invalid",
            error instanceof Error ? error.message : String(error),
            path,
          ),
        );
      }
      return base.exists(path, context);
    },
    async readTextFile(path, context) {
      localReadPath(store.home, root, path);
      return base.readTextFile(path, context);
    },
    async openBinaryReader(path, options, context) {
      localReadPath(store.home, root, path, false);
      return base.openBinaryReader(path, options, context);
    },
    async readBinaryFile(path, context) {
      localReadPath(store.home, root, path);
      return base.readBinaryFile(path, context);
    },
    async openTextLineReader(path, context) {
      localReadPath(store.home, root, path, false);
      return base.openTextLineReader(path, context);
    },
    async readTextLines(path, options, context) {
      localReadPath(store.home, root, path, false);
      return base.readTextLines(path, options, context);
    },
    async fileInfo(path, context) {
      localReadPath(store.home, root, path, false);
      return base.fileInfo(path, context);
    },
    async appendFile(path, content, context) {
      localWritePath(store.home, root, path);
      return base.appendFile(path, content, context);
    },
    async truncateFile(path, size, context) {
      localWritePath(store.home, root, path);
      return base.truncateFile(path, size, context);
    },
    async writeFile(
      path: string,
      content: string | Uint8Array,
      ctx: Context,
    ): Promise<Result<void, FileError>> {
      const target = localWritePath(store.home, root, path);
      const newBytes =
        typeof content === "string"
          ? Buffer.byteLength(content)
          : content.byteLength;
      ensure(
        newBytes <= HOST_LIMITS.fileBytes &&
          (typeof content !== "string" || !content.includes("\0")),
        "File is too large or contains binary data",
      );
      const write = () => base.writeFile(path, content, ctx);
      if (!enforcedQuota || !containsPath(root, target)) return write();
      return withQuotaLock(workspace.root, async () => {
        let previousBytes = 0;
        try {
          previousBytes = (await stat(target)).size;
        } catch {
          previousBytes = 0;
        }
        checkWorkspaceGrowth(store, workspace, newBytes - previousBytes);
        return write();
      });
    },
    async exec(
      command: string | readonly string[],
      options: ShellExecOptions | undefined,
      ctx: Context,
    ): Promise<Result<ShellExecResult, ExecutionError>> {
      const policy = localExecution(workspace.git);
      if (policy.mode === "native") return base.exec(command, options, ctx);
      return runHostExec(host, root, command, options, ctx, policy);
    },
  };
  return new Proxy(base, {
    get(target, prop) {
      if (prop in overrides) return overrides[prop as keyof ExecutionEnv];
      const value = Reflect.get(target, prop, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
    set(target, prop, value) {
      return Reflect.set(target, prop, value, target);
    },
  });
}

function createRemoteWorkspaceEnv(
  workspace: WorkspaceRef,
  host: Host,
  root: string,
): ExecutionEnv {
  const normalizedRoot = root.replace(/\/+$/, "");
  const toRel = (absOrRel: string) => {
    if (absOrRel === normalizedRoot || absOrRel === root) return ".";
    if (absOrRel.startsWith(normalizedRoot + "/"))
      return absOrRel.slice(normalizedRoot.length + 1);
    return absOrRel;
  };
  const unsupported = <T>(path?: string): Promise<Result<T, FileError>> =>
    Promise.resolve(
      err(new FileError("not_supported", "Not supported on SSH workspace", path)),
    );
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
      const rel = toRel(absPath);
      try {
        const info = await host.lstat(root, rel);
        return ok(info.exists);
      } catch (error) {
        return err(
          new FileError(
            "invalid",
            error instanceof Error ? error.message : String(error),
            absPath,
          ),
        );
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
        size: info.size,
        mtimeMs: info.mtimeMs,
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
      const file = await host.readBytes(root, rel);
      const data = Buffer.from(file.data);
      const info: FileInfo = {
        name: posix.basename(absPath),
        path: absPath,
        kind: "file",
        size: file.bytes,
        mtimeMs: file.mtimeMs,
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
    async readBinaryFile(absPath) {
      const rel = toRel(absPath);
      await locate(host, root, rel, false);
      const file = await host.readBytes(root, rel);
      return ok(Buffer.from(file.data));
    },
    async writeFile(absPath, content) {
      if (typeof content !== "string")
        return Promise.resolve(
          err(
            new FileError(
              "not_supported",
              "Binary writes are not supported on SSH workspaces",
              absPath,
            ),
          ),
        );
      const rel = toRel(absPath);
      const parts = checkRelative(rel);
      const path = parts.length ? parts.join("/") : ".";
      await locate(host, root, path, true);
      const existing = await host.lstat(root, path);
      if (existing.exists)
        ensure(
          existing.file && !existing.symlink && existing.nlink === 1,
          "Path does not exist or its type is not allowed",
          403,
        );
      const prior = existing.exists ? await host.readText(root, path) : undefined;
      await host.writeText(root, path, content, prior);
      return ok(undefined);
    },
    exec(command, options, ctx) {
      return runHostExec(host, root, command, options, ctx, { mode: "native" });
    },
    openTextLineReader: (path) => unsupported(path),
    readTextLines: (path) => unsupported(path),
    appendFile: (path) => unsupported(path),
    truncateFile: (path) => unsupported(path),
    flushFile: (path) => unsupported(path),
    flushDir: (path) => unsupported(path),
    renameFile: (sourcePath) => unsupported(sourcePath),
    listDir: (path) => unsupported(path),
    openDirReader: (path) => unsupported(path),
    watch: () => unsupported(),
    async canonicalPath(path) {
      const resolved = posix.isAbsolute(path) ? path : posix.resolve(root, path);
      const rel = toRel(resolved);
      const parts = checkRelative(rel);
      return ok(joined(root, parts.length ? parts.join("/") : "."));
    },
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
  workspace: WorkspaceRef,
  host: Host,
  root: string,
): ExecutionEnv {
  return workspace.ssh
    ? createRemoteWorkspaceEnv(workspace, host, root)
    : createLocalWorkspaceEnv(store, workspace, host, root);
}
