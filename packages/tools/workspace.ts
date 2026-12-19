import { textPage } from "./pages.ts";
import { assertWritable, verifyWorkspace } from "../permissions/projects.ts";
import { sensitive, type Workspace } from "../permissions/directories.ts";
import { checkWorkspaceGrowth } from "../permissions/defaultWorkspace.ts";
import type { WorkspaceAccess } from "../contracts/index.ts";
import { checkProjectTargets } from "../permissions/mode.ts";
import { processTools } from "./process.ts";
import {
  closeSync,
  constants,
  fstatSync,
  linkSync,
  lstatSync,
  openSync,
  opendirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { z } from "zod";
import { digest, ensure, uid, type Store } from "../storage/index.ts";
import type { Expose } from "./index.ts";

const file = z.string().min(1).max(1000);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const folder = file.default(".");
function locate(root: string, path: string, create = false) {
  ensure(
    path === "." || (!isAbsolute(path) && !/[:\x00-\x1f]/.test(path)),
    "只接受工作区相对路径",
  );
  if (path === ".") return root;
  const parts = path.split(/[\\/]/);
  let target = root;
  for (const [i, part] of parts.entries()) {
    ensure(
      part && !sensitive.test(part) && !/[. ]$/.test(part),
      "禁止访问隐藏路径或凭据",
      403,
    );
    target = join(target, part);
    const stat = lstatSync(target, { throwIfNoEntry: false });
    if (!stat && create && i === parts.length - 1) break;
    ensure(
      stat &&
        !stat.isSymbolicLink() &&
        (stat.isDirectory() || (stat.isFile() && stat.nlink === 1)),
      "路径不存在或类型不允许",
      403,
    );
  }
  return target;
}
function readText(path: string) {
  const fd = openSync(
    path,
    constants.O_RDONLY |
      (constants.O_NOFOLLOW ?? 0) |
      (constants.O_NONBLOCK ?? 0),
  );
  try {
    const stat = fstatSync(fd);
    ensure(
      stat.isFile() && stat.nlink === 1 && stat.size <= 2_000_000,
      "只支持 2 MB 以内的普通文本文件",
    );
    const bytes = readFileSync(fd);
    ensure(!bytes.includes(0), "不支持二进制文件");
    return {
      content: new TextDecoder("utf-8", {
        fatal: true,
        ignoreBOM: true,
      }).decode(bytes),
      hash: digest(bytes),
      bytes: bytes.length,
      mode: stat.mode & 0o777,
    };
  } finally {
    closeSync(fd);
  }
}
function save(
  store: Store,
  workspace: Workspace,
  path: string,
  content: string,
  prior?: ReturnType<typeof readText>,
) {
  const bytes = Buffer.byteLength(content);
  ensure(
    bytes <= 2_000_000 && !content.includes("\0"),
    "文件过大或包含二进制数据",
  );
  checkWorkspaceGrowth(store, workspace, bytes - (prior?.bytes ?? 0));
  const tmp = join(dirname(path), "." + uid("suo"));
  writeFileSync(tmp, content, {
    flag: "wx",
    mode: prior?.mode ?? 0o600,
    flush: true,
  });
  try {
    if (prior) {
      ensure(readText(path).hash === prior.hash, "文件已变更，请重新读取", 409);
      renameSync(tmp, path);
    } else linkSync(tmp, path);
  } finally {
    rmSync(tmp, { force: true });
  }
  return { hash: digest(content), bytes };
}
function* entries(
  root: string,
  path: string,
  deep: boolean,
): Generator<{ path: string; folder: boolean }> {
  const queue = [path];
  let budget = 5000;
  while (queue.length) {
    const dir = queue.shift()!;
    const handle = opendirSync(locate(root, dir));
    try {
      for (let item; (item = handle.readSync());) {
        ensure(--budget >= 0, "目录过大，请缩小查找范围");
        if (
          sensitive.test(item.name) ||
          /[\\:\x00-\x1f]|[. ]$/.test(item.name) ||
          !(item.isDirectory() || item.isFile())
        )
          continue;
        const child = dir === "." ? item.name : dir + "/" + item.name;
        if (deep && item.isDirectory() && item.name !== "node_modules")
          queue.push(child);
        yield { path: child, folder: item.isDirectory() };
      }
    } finally {
      handle.closeSync();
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
  function root() {
    signal.throwIfAborted();
    return verifyWorkspace(store, chat, project);
  }
  const page = {
    path: folder,
    offset: z.number().int().min(0).max(5000).default(0),
  };
  for (const name of ["ls", "find", "grep"]) {
    expose(
      name,
      {
        ls: "列出工作区目录",
        find: "递归查找文件名包含指定文字的项目，跳过 node_modules 子目录",
        grep: "递归按字面量检索 UTF-8 文件，返回匹配行，跳过 node_modules 子目录",
      }[name]!,
      name === "ls" ? page : { ...page, query: z.string().min(1).max(300) },
      async (a, active) => {
        const base = root();
        const items = [];
        let skipped = 0,
          bytes = 0,
          offset = a.offset,
          scanned = 0;
        for (const entry of entries(base, a.path, name !== "ls")) {
          if (++scanned % 32 === 0) {
            await setImmediate(undefined, { signal: active });
            root();
          }
          if (name === "grep") {
            if (entry.folder) continue;
            let txt: string;
            try {
              txt = readText(locate(base, entry.path)).content;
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
          } else if (name === "ls" || basename(entry.path).includes(a.query)) {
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
    "读取工作区 UTF-8 文件，返回全文哈希和下一段偏移",
    { path: file, offset: z.number().int().nonnegative().default(0) },
    (a) => {
      const { content, hash } = readText(locate(root(), a.path));
      return { hash, ...textPage(content, a.offset, 12000, { hash }) };
    },
    { read: true },
  );
  if (access === "shell" || inspectCommands)
    processTools(expose, store, chat, signal, project, root, inspectCommands);
  if (access === "read") return;
  function writablePath(path: string, create = false) {
    const directory = root();
    assertWritable(store, chat, project);
    const target = locate(directory, path, create);
    checkProjectTargets(store, directory, [target]);
    return target;
  }
  const writeApproval = {
    effect: "change" as const,
    approval: "修改工作区中的文件",
    directory: project.directory,
  };
  expose(
    "write",
    "创建工作区文件，覆盖已有文件必须提交 read 返回的 hash",
    { path: file, content: z.string().max(200000), hash: hash.optional() },
    (a) => {
      const path = writablePath(a.path, true);
      if (!a.hash) {
        ensure(
          !lstatSync(path, { throwIfNoEntry: false }),
          "文件已存在，先读取并提供 hash",
        );
        return save(store, project, path, a.content);
      }
      const prior = readText(path);
      ensure(a.hash === prior.hash, "文件已变更，请重新读取", 409);
      return save(store, project, path, a.content, prior);
    },
    writeApproval,
  );
  expose(
    "edit",
    "用新文本替换文件中唯一一处匹配，需 read 返回的 hash",
    {
      path: file,
      hash,
      oldText: z.string().min(1).max(64000),
      newText: z.string().max(64000),
    },
    (a) => {
      const path = writablePath(a.path);
      const prior = readText(path);
      ensure(prior.hash === a.hash, "文件已变更，请重新读取", 409);
      const pos = prior.content.indexOf(a.oldText);
      ensure(
        pos !== -1 && prior.content.lastIndexOf(a.oldText) === pos,
        "原文必须恰好匹配一处",
      );
      return save(
        store,
        project,
        path,
        prior.content.slice(0, pos) +
          a.newText +
          prior.content.slice(pos + a.oldText.length),
        prior,
      );
    },
    writeApproval,
  );
}
