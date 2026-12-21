import type { GitView } from "../host/sandbox.ts";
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
import {
  invalidPathCharacters,
  sensitivePath,
  type SshTarget,
} from "../contracts/workspace.ts";

export type Directory = {
  directory: string;
  identity: string;
  namespace?: string;
};
export type Workspace = Directory & {
  binding?: string;
  projectId?: string;
  copy?: {
    source: Workspace;
    ownerId: string;
    worktree: boolean;
    git?: GitView;
  };
  isolated?: boolean;
  ssh?: SshTarget;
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
    "Enter a valid directory path",
  );
  const raw = parsed.data;
  const path = raw.startsWith("~/") ? join(homedir(), raw.slice(2)) : raw;
  ensure(isAbsolute(path), "Enter an absolute path or a path starting with ~/");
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
      !directory.split(sep).some((part) => sensitivePath.test(part)) &&
      !invalidPathCharacters.test(directory),
    "This directory is protected; choose an independent working directory",
    403,
  );
}

export function inspectDirectory(path: string): Directory {
  try {
    const directory = realpathSync(path);
    const stat = statSync(directory, { bigint: true });
    ensure(stat.isDirectory(), "Choose a directory");
    return { directory, identity: `${stat.dev}:${stat.ino}` };
  } catch (error) {
    if (error instanceof Problem) throw error;
    throw new Problem("Check that the directory exists and is accessible");
  }
}
