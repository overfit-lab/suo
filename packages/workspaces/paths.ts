import { realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import nativePath, {
  basename,
  dirname,
  isAbsolute,
  join,
  parse,
  posix,
  resolve,
  sep,
} from "node:path";
import { ensure, Problem, type Store } from "../storage/index.ts";
import {
  invalidPathCharacters,
  sensitivePath,
  workspaceDirectory,
} from "../contracts/workspace.ts";
import type { Directory } from "./types.ts";
import { localSlashes } from "../policy/paths.ts";
import { defaultProjectSettings } from "../contracts/project.ts";

export function builtInWorkspace(store: Store) {
  return join(canonical(store.home), defaultProjectSettings.folder);
}

export function sameDirectory(current: Directory, target: Directory) {
  return (
    current.directory === target.directory &&
    current.identity === target.identity
  );
}

export function containsPath(parent: string, path: string, namespace?: string) {
  const paths = namespace ? posix : nativePath;
  const child = paths.relative(parent, path);
  return !paths.isAbsolute(child) && child !== ".." && !child.startsWith(".." + paths.sep);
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
  const raw = localSlashes(parsed.data);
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
