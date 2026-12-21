import { fileTracker } from "../permissions/snapshots.ts";
import { assertWritable } from "../permissions/projects.ts";
import { containsPath, type Workspace } from "../permissions/directories.ts";
import type { WorkspaceAccess } from "../contracts/index.ts";
import { sensitivePath } from "../contracts/workspace.ts";
import { checkProjectTargets } from "../permissions/mode.ts";
import { credentialPath } from "../permissions/effects.ts";
import { processTools } from "./process.ts";
import { createWorkspaceEnv } from "../host/env.ts";
import { openWorkspaceHost } from "../host/open.ts";
import { locate, resolveLocalPath } from "../host/paths.ts";
import type { Host } from "../host/types.ts";
import { isAbsolute, join, relative } from "node:path";
import { setImmediate } from "node:timers/promises";
import { z } from "zod";
import { ensure, type Store } from "../storage/index.ts";
import type { Expose } from "./index.ts";
import { filePath, readOffset } from "./fields.ts";
import { runPiEdit, runPiRead, runPiWrite } from "./piCoding.ts";

const file = filePath;
const folder = file.default(".");

async function* entries(
  host: Host,
  root: string,
  path: string,
  deep: boolean,
): AsyncGenerator<{ path: string; folder: boolean }> {
  const local = host.kind === "local";
  const initial = local
    ? path === "."
      ? "."
      : path.startsWith("~/") || path === "~" || isAbsolute(path)
        ? resolveLocalPath(root, path)
        : path
    : path;
  const queue = [initial];
  let budget = 5000;
  while (queue.length) {
    const dir = queue.shift()!;
    if (!local) await locate(host, root, dir);
    for (const item of await host.readdir(root, dir)) {
      ensure(--budget >= 0, "Directory is too large; narrow the search");
      if (
        !local &&
        (sensitivePath.test(item.name) || /[\\:\x00-\x1f]|[. ]$/.test(item.name))
      )
        continue;
      const child =
        dir === "."
          ? item.name
          : isAbsolute(dir)
            ? join(dir, item.name)
            : dir + "/" + item.name;
      if (
        deep &&
        item.folder &&
        item.name !== "node_modules" &&
        item.name !== ".git"
      )
        queue.push(child);
      yield { path: child, folder: item.folder };
    }
  }
}

export function workspaceTools(
  expose: Expose,
  store: Store,
  chat: string,
  signal: AbortSignal,
  access: WorkspaceAccess,
  workspace: Workspace,
  source: string | undefined,
  inspectCommands = false,
) {
  const track = fileTracker(store, chat, source, workspace);
  async function open() {
    signal.throwIfAborted();
    return openWorkspaceHost(store, workspace, chat);
  }
  const page = {
    path: folder.describe("Directory path"),
    offset: readOffset(5000),
  };
  for (const name of ["ls", "find", "grep"]) {
    expose(
      name,
      {
        ls: "List workspace files.",
        find: "Find files by name under path; skips node_modules.",
        grep: "Search UTF-8 files for literal text and return lines; skips node_modules.",
      }[name]!,
      name === "ls"
        ? page
        : {
            ...page,
            query: z
              .string()
              .min(1)
              .max(300)
              .describe(
                name === "find"
                  ? "File name substring"
                  : "Literal text to search",
              ),
          },
      async (a, active) => {
        let { host, root } = await open();
        const items = [];
        let skipped = 0,
          bytes = 0,
          offset = a.offset,
          scanned = 0;
        for await (const entry of entries(host, root, a.path, name !== "ls")) {
          if (++scanned % 32 === 0) {
            await setImmediate(undefined, { signal: active });
            ({ host, root } = await open());
          }
          if (name === "grep") {
            if (entry.folder) continue;
            let txt: string;
            try {
              txt = (await host.readText(root, entry.path)).content;
            } catch {
              skipped++;
              continue;
            }
            bytes += Buffer.byteLength(txt);
            ensure(bytes <= 24_000_000, "Too much text; narrow the directory");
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
          } else if (
            name === "ls" ||
            entry.path.split("/").at(-1)!.includes(a.query)
          ) {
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
    "Read a text file or image (jpg, png, gif, webp, bmp). Text is paged by line offset and limit.",
    {
      path: file,
      offset: z
        .number()
        .int()
        .min(1)
        .optional()
        .describe("Line number to start reading from (1-indexed)"),
      limit: z
        .number()
        .int()
        .min(1)
        .optional()
        .describe("Maximum number of lines to read"),
    },
    async (a, active) => {
      const { host, root } = await open();
      if (host.kind === "local") resolveLocalPath(root, a.path);
      const env = createWorkspaceEnv(store, chat, workspace, host, root);
      return runPiRead(a, env, active);
    },
    {
      read: true,
      effect: (a: { path?: string }) => {
        if (workspace.ssh || !a?.path) return "read";
        const target = resolveLocalPath(workspace.directory, a.path);
        return credentialPath(target) ? "credentials" : "read";
      },
      approval: (a: { path?: string }) => {
        if (workspace.ssh || !a?.path) return undefined;
        const target = resolveLocalPath(workspace.directory, a.path);
        return credentialPath(target) ? "读取敏感凭据文件" : undefined;
      },
      directory: workspace.directory,
      namespace: workspace.namespace,
    },
  );
  if (access === "shell" || inspectCommands)
    processTools(
      expose,
      store,
      chat,
      signal,
      workspace,
      open,
      track,
      inspectCommands,
    );
  if (access === "read") return;
  async function withWritableEnv<T>(
    path: string,
    fn: (env: ReturnType<typeof createWorkspaceEnv>) => Promise<T>,
  ): Promise<T> {
    const { host, root } = await open();
    assertWritable(store, chat, workspace);
    let trackPath: string | undefined;
    if (host.kind === "local") {
      const target = resolveLocalPath(root, path);
      checkProjectTargets(store, root, [target], workspace.namespace);
      if (containsPath(root, target)) trackPath = relative(root, target) || undefined;
    }
    const finish = trackPath ? track(trackPath) : undefined;
    let completed = false;
    try {
      const result = await fn(createWorkspaceEnv(store, chat, workspace, host, root));
      completed = true;
      return result;
    } finally {
      finish?.(completed);
    }
  }
  const writeApproval = {
    effect: (a: { path?: string }) => {
      if (workspace.ssh || !a?.path) return "change" as const;
      const target = resolveLocalPath(workspace.directory, a.path);
      if (credentialPath(target)) return "credentials" as const;
      if (!containsPath(workspace.directory, target))
        return "irreversible" as const;
      return "change" as const;
    },
    approval: "修改文件",
    directory: workspace.directory,
    namespace: workspace.namespace,
  };
  expose(
    "write",
    "Create or overwrite a workspace file. Automatically creates parent directories.",
    {
      path: file,
      content: z.string(),
    },
    (a, active) =>
      withWritableEnv(a.path, (env) => runPiWrite(a, env, active)),
    writeApproval,
  );
  expose(
    "edit",
    "Edit a single file using exact non-overlapping replacements against the original file.",
    {
      path: file,
      edits: z
        .array(
          z
            .object({
              oldText: z
                .string()
                .min(1)
                .describe("Exact text for one targeted replacement; must be unique in the original file"),
              newText: z.string().describe("Replacement text"),
            })
            .strict(),
        )
        .min(1)
        .describe("One or more non-overlapping targeted replacements"),
    },
    (a, active) =>
      withWritableEnv(a.path, (env) => runPiEdit(a, env, active)),
    writeApproval,
  );
}
