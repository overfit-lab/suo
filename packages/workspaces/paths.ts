import { realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, parse, resolve } from "node:path";
import { ensure, Problem, type Store } from "../storage/index.ts";
import {
  invalidPathCharacters,
  workspaceDirectory,
  type Directory,
} from "../contracts/workspace.ts";
import {
  canonical,
  containsPath,
  credentialPath,
  localSlashes,
  overlaps,
} from "../shared/paths.ts";
import { defaultProjectSettings } from "../contracts/project.ts";

export { canonical, containsPath, overlaps };

export function builtInWorkspace(store: Store) {
  return join(canonical(store.home), defaultProjectSettings.folder);
}

export function sameDirectory(current: Directory, target: Directory) {
  return (
    current.directory === target.directory &&
    current.identity === target.identity
  );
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

export function checkDirectory(store: Store, directory: string) {
  ensure(
    directory !== parse(directory).root &&
      !overlaps(directory, realpathSync(store.home)) &&
      !containsPath(directory, realpathSync(homedir())) &&
      !credentialPath(directory) &&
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
