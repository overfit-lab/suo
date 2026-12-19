import { textPage } from "./pages.ts";
import { assertWritable } from "../permissions/projects.ts";
import type { Workspace } from "../permissions/directories.ts";
import { checkWorkspaceGrowth } from "../permissions/defaultWorkspace.ts";
import type { WorkspaceAccess } from "../contracts/index.ts";
import { sensitivePath } from "../contracts/workspace.ts";
import { checkProjectTargets } from "../permissions/mode.ts";
import { processTools } from "./process.ts";
import { openWorkspaceHost } from "../host/open.ts";
import { joined, relativeParts } from "../host/paths.ts";
import type { Host, HostFile } from "../host/types.ts";
import { setImmediate } from "node:timers/promises";
import { z } from "zod";
import { digest, ensure, uid, type Store } from "../storage/index.ts";
import type { Expose } from "./index.ts";

const file = z.string().min(1).max(1000);
const hash = z
  .string()
  .regex(/^[a-f0-9]{64}$/)
  .describe("Hash from read; needed to overwrite or edit");
const folder = file.default(".");

async function locate(
  host: Host,
  root: string,
  path: string,
  create = false,
) {
  const parts = relativeParts(path);
  let current = "";
  for (const [i, part] of parts.entries()) {
    ensure(
      part && !sensitivePath.test(part) && !/[. ]$/.test(part),
      "禁止访问隐藏路径或凭据",
      403,
    );
    current = current ? current + "/" + part : part;
    const stat = await host.lstat(root, current);
    if (!stat.exists && create && i === parts.length - 1) break;
    ensure(
      stat.exists &&
        !stat.symlink &&
        (stat.directory || (stat.file && stat.nlink === 1)),
      "路径不存在或类型不允许",
      403,
    );
  }
  return joined(root, current || ".");
}

async function save(
  store: Store,
  workspace: Workspace,
  host: Host,
  root: string,
  path: string,
  content: string,
  prior?: HostFile,
) {
  const bytes = Buffer.byteLength(content);
  ensure(
    bytes <= 2_000_000 && !content.includes("\0"),
    "文件过大或包含二进制数据",
  );
  checkWorkspaceGrowth(store, workspace, bytes - (prior?.bytes ?? 0));
  return host.writeText(root, path, content, prior);
}

async function* entries(
  host: Host,
  root: string,
  path: string,
  deep: boolean,
): AsyncGenerator<{ path: string; folder: boolean }> {
  const queue = [path];
  let budget = 5000;
  while (queue.length) {
    const dir = queue.shift()!;
    await locate(host, root, dir);
    for (const item of await host.readdir(root, dir)) {
      ensure(--budget >= 0, "目录过大，请缩小查找范围");
      if (
        sensitivePath.test(item.name) ||
        /[\\:\x00-\x1f]|[. ]$/.test(item.name)
      )
        continue;
      const child = dir === "." ? item.name : dir + "/" + item.name;
      if (deep && item.folder && item.name !== "node_modules")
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
  project: Workspace,
  inspectCommands = false,
) {
  async function open() {
    signal.throwIfAborted();
    return openWorkspaceHost(store, project, chat);
  }
  const page = {
    path: folder.describe("Directory path"),
    offset: z
      .number()
      .int()
      .min(0)
      .max(5000)
      .default(0)
      .describe("Page offset"),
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
        : { ...page, query: z.string().min(1).max(300).describe("Match text") },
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
            ensure(bytes <= 24_000_000, "文本过多，请缩小目录");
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
          } else if (name === "ls" || entry.path.split("/").at(-1)!.includes(a.query)) {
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
      offset: z
        .number()
        .int()
        .nonnegative()
        .default(0)
        .describe("Read offset"),
    },
    async (a) => {
      const { host, root } = await open();
      await locate(host, root, a.path);
      const { content, hash } = await host.readText(root, a.path);
      return { hash, ...textPage(content, a.offset, 12000, { hash }) };
    },
    { read: true },
  );
  if (access === "shell" || inspectCommands)
    processTools(
      expose,
      store,
      chat,
      signal,
      project,
      open,
      inspectCommands,
    );
  if (access === "read") return;
  async function writablePath(path: string, create = false) {
    const { host, root } = await open();
    assertWritable(store, chat, project);
    const target = await locate(host, root, path, create);
    checkProjectTargets(store, root, [target], project.namespace);
    return { host, root };
  }
  const writeApproval = {
    effect: "change" as const,
    approval: "修改工作区中的文件",
    directory: project.directory,
    namespace: project.namespace,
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
          "文件已存在，先读取并提供 hash",
        );
        return save(store, project, host, root, a.path, a.content);
      }
      const prior = await host.readText(root, a.path);
      ensure(a.hash === prior.hash, "文件已变更，请重新读取", 409);
      return save(store, project, host, root, a.path, a.content, prior);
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
      ensure(prior.hash === a.hash, "文件已变更，请重新读取", 409);
      const pos = prior.content.indexOf(a.oldText);
      ensure(
        pos !== -1 && prior.content.lastIndexOf(a.oldText) === pos,
        "原文必须恰好匹配一处",
      );
      return save(
        store,
        project,
        host,
        root,
        a.path,
        prior.content.slice(0, pos) +
          a.newText +
          prior.content.slice(pos + a.oldText.length),
        prior,
      );
    },
    writeApproval,
  );
}
