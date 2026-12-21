import {
  accessSync,
  constants,
  lstatSync,
  mkdirSync,
  opendirSync,
  realpathSync,
} from "node:fs";
import { join } from "node:path";
import {
  defaultProjectId,
  defaultProjectSettings as settings,
  defaultProjectFields,
} from "../contracts/project.ts";
import { ensure, Problem, uid, type Store } from "../storage/index.ts";
import {
  canonical,
  checkDirectory,
  directoryPath,
  inspectDirectory,
  overlaps,
  sameDirectory,
  type Workspace,
} from "./directories.ts";

export function defaultProject(store: Store) {
  return store.need(defaultProjectId, "project");
}
export function validateProjectQuota(value: unknown) {
  ensure(
    typeof value === "number" &&
      value > 0 &&
      Number.isSafeInteger(value) &&
      Number.isSafeInteger(value * settings.bytesPerMB),
    "Enter a valid space quota in MB, minimum 1.",
  );
}

// Changing the root revokes grants even when the previous location is later reused.
export function defaultProjectRoot(store: Store, input: unknown) {
  const builtIn = join(realpathSync(store.home), settings.folder);
  const directory = input === "" ? builtIn : directoryPath(input);
  ensure(canonical(directory) === directory, "Enter the real path of the directory");
  if (directory !== builtIn) checkDirectory(store, directory);
  ensure(
    !store
      .all("project")
      .some(
        (project) =>
          project.id !== defaultProjectId &&
          !project.namespace &&
          project.directory &&
          project.binding &&
          overlaps(project.directory, directory),
      ),
    "Choose a directory independent of bound projects",
    403,
  );
  try {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    accessSync(directory, constants.R_OK | constants.W_OK | constants.X_OK);
  } catch {
    throw new Problem("Check the default project directory and read/write permissions");
  }
  const target = inspectDirectory(directory);
  ensure(target.directory === directory, "Enter the real path of the directory");
  const previous = store.get(defaultProjectId);
  return {
    ...target,
    binding:
      previous?.binding && sameDirectory(previous, target)
        ? previous.binding
        : uid("binding"),
  };
}

export function initializeDefaultProject(store: Store) {
  const current = store.get(defaultProjectId);
  if (current?.binding) return;
  store.put(
    "project",
    {
      ...defaultProjectFields,
      quotaMB: current?.quotaMB ?? settings.quotaMB,
      ...defaultProjectRoot(store, ""),
      ...(current ? { proactive: current.proactive } : {}),
    },
    defaultProjectId,
  );
}
export function workspaceUsage(directory: string, stopAfter = Infinity) {
  let bytes = 0;
  const pending = [directory];
  try {
    while (pending.length) {
      const path = pending.pop()!;
      const handle = opendirSync(path);
      try {
        for (let item; (item = handle.readSync());) {
          const child = join(path, item.name);
          if (item.isDirectory()) pending.push(child);
          if (item.isFile()) bytes += lstatSync(child).size;
          if (bytes > stopAfter) return bytes;
        }
      } finally {
        handle.closeSync();
      }
    }
  } catch {
    throw new Problem("Check read permissions for files and directories in the default project");
  }
  return bytes;
}

export function checkWorkspaceGrowth(
  store: Store,
  grant: Workspace,
  growth: number,
) {
  if (grant.projectId !== defaultProjectId || grant.copy || growth <= 0) return;
  const quota = defaultProject(store).quotaMB;
  const remaining = Number(quota) * settings.bytesPerMB - growth;
  ensure(
    remaining >= 0 && workspaceUsage(grant.directory, remaining) <= remaining,
    `Writing would exceed the default project ${quota} MB space quota; remove files or increase the quota.`,
    413,
  );
}
