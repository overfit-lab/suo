import { fileTracker, type Track } from "../permissions/snapshots.ts";
import { textPage } from "./pages.ts";
import { assertWritable } from "../permissions/projects.ts";
import { containsPath, type Workspace } from "../permissions/directories.ts";
import { checkWorkspaceGrowth } from "../permissions/defaultProject.ts";
import type { WorkspaceAccess } from "../contracts/index.ts";
import { sensitivePath } from "../contracts/workspace.ts";
import { checkProjectTargets } from "../permissions/mode.ts";
import { credentialPath } from "../permissions/effects.ts";
import { processTools } from "./process.ts";
import { openWorkspaceHost } from "../host/open.ts";
import { locate, resolveLocalPath } from "../host/paths.ts";
import type { Host, HostFile } from "../host/types.ts";
import { isAbsolute, join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { z } from "zod";
import { ensure, type Store } from "../storage/index.ts";
import type { Expose } from "./index.ts";
import { fileHash, filePath, readOffset } from "./fields.ts";

const file = filePath;
const hash = fileHash;
const folder = file.default(".");

async function save(
  store: Store,
  workspace: Workspace,
  host: Host,
  root: string,
  path: string,
  track: Track,
  content: string,
  prior?: HostFile,
) {
  const bytes = Buffer.byteLength(content);
  ensure(
    bytes <= 2_000_000 && !content.includes("\0"),
    "File is too large or contains binary data",
  );
  checkWorkspaceGrowth(store, workspace, bytes - (prior?.bytes ?? 0));
  const finish = track(path);
  let completed = false;
  try {
    const result = await host.writeText(root, path, content, prior);
    completed = true;
    return result;
  } finally {
    finish?.(completed);
  }
}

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
    "Read a workspace UTF-8 file; returns hash and next offset.",
    {
      path: file,
      offset: readOffset(),
    },
    async (a) => {
      const { host, root } = await open();
      if (host.kind === "local") resolveLocalPath(root, a.path);
      else await locate(host, root, a.path);
      const { content, hash } = await host.readText(root, a.path);
      return { hash, ...textPage(content, a.offset, 12000, { hash }) };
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
  async function writablePath(path: string, create = false) {
    const { host, root } = await open();
    assertWritable(store, chat, workspace);
    if (host.kind === "local") {
      const target = resolveLocalPath(root, path);
      checkProjectTargets(store, root, [target], workspace.namespace);
    } else {
      const target = await locate(host, root, path, create);
      checkProjectTargets(store, root, [target], workspace.namespace);
    }
    return { host, root };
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
    "Create or overwrite a workspace file.",
    {
      path: file,
      content: z.string().max(200000),
      hash: hash.optional(),
    },
    async (a) => {
      const { host, root } = await writablePath(a.path, true);
      if (!a.hash) {
        ensure(
          !(await host.lstat(root, a.path)).exists,
          "File already exists; read it and provide hash first",
        );
        return save(store, workspace, host, root, a.path, track, a.content);
      }
      const prior = await host.readText(root, a.path);
      ensure(a.hash === prior.hash, "File changed; read it again", 409);
      return save(
        store,
        workspace,
        host,
        root,
        a.path,
        track,
        a.content,
        prior,
      );
    },
    writeApproval,
  );
  expose(
    "edit",
    "Replace the single matching occurrence in a workspace file.",
    {
      path: file,
      hash,
      oldText: z
        .string()
        .min(1)
        .max(64000)
        .describe("Exact text; must match once"),
      newText: z.string().max(64000),
    },
    async (a) => {
      const { host, root } = await writablePath(a.path);
      const prior = await host.readText(root, a.path);
      ensure(prior.hash === a.hash, "File changed; read it again", 409);
      const pos = prior.content.indexOf(a.oldText);
      ensure(
        pos !== -1 && prior.content.lastIndexOf(a.oldText) === pos,
        "oldText must match exactly once",
      );
      return save(
        store,
        workspace,
        host,
        root,
        a.path,
        track,
        prior.content.slice(0, pos) +
          a.newText +
          prior.content.slice(pos + a.oldText.length),
        prior,
      );
    },
    writeApproval,
  );
}
