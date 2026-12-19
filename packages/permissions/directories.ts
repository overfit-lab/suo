import { realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  parse,
  relative,
  resolve,
  sep,
} from "node:path";
import { ensure, Problem, type Store } from "../storage/index.ts";
import { workspaceDirectory, type Item } from "../contracts/index.ts";

const invalidPathCharacters = /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/;
export const sensitive =
  /^(?:\.|id_(?:rsa|ed25519|ecdsa)(?:\.|$)|credentials(?:\.|$)|secrets?(?:\.|$))|\.(?:key|pem|pfx|p12|kdbx|env)$/i;
export type Directory = { directory: string; identity: string };
export type Workspace = Directory & {
  binding?: string;
  projectId?: string;
  isDefault?: true;
};

export function sameDirectory(current: Directory | Item, target: Directory) {
  return (
    current.directory === target.directory &&
    current.identity === target.identity
  );
}

export function containsPath(parent: string, path: string) {
  const child = relative(parent, path);
  return !isAbsolute(child) && child !== ".." && !child.startsWith(".." + sep);
}

export function overlaps(left: string, right: string) {
  return containsPath(left, right) || containsPath(right, left);
}

export function directoryPath(input: unknown) {
  const parsed = workspaceDirectory.safeParse(input);
  ensure(
    parsed.success && !invalidPathCharacters.test(parsed.data),
    "请填写有效的目录路径",
  );
  const raw = parsed.data;
  const path = raw.startsWith("~/") ? join(homedir(), raw.slice(2)) : raw;
  ensure(isAbsolute(path), "请填写绝对路径或以 ~/ 开头的目录");
  return resolve(path);
}

export function canonical(path: string) {
  let parent = path;
  const suffix: string[] = [];
  for (;;) {
    try {
      return join(realpathSync(parent), ...suffix.reverse());
    } catch {
      if (parent === dirname(parent)) return path;
      suffix.push(basename(parent));
      parent = dirname(parent);
    }
  }
}

export function checkDirectory(store: Store, directory: string) {
  ensure(
    directory !== parse(directory).root &&
      !overlaps(directory, realpathSync(store.home)) &&
      !containsPath(directory, realpathSync(homedir())) &&
      !directory.split(sep).some((part) => sensitive.test(part)) &&
      !invalidPathCharacters.test(directory),
    "该目录受保护，请选择独立的工作目录",
    403,
  );
}

export function inspectDirectory(path: string): Directory {
  try {
    const directory = realpathSync(path);
    const stat = statSync(directory, { bigint: true });
    ensure(stat.isDirectory(), "请选择一个目录");
    return { directory, identity: `${stat.dev}:${stat.ino}` };
  } catch (error) {
    if (error instanceof Problem) throw error;
    throw new Problem("请检查目录是否存在且可访问");
  }
}
