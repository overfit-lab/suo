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
    "请填写有效的空间配额，单位为 MB，最小为 1。",
  );
}

// Changing the root revokes grants even when the previous location is later reused.
export function defaultProjectRoot(store: Store, input: unknown) {
  const builtIn = join(realpathSync(store.home), settings.folder);
  const directory = input === "" ? builtIn : directoryPath(input);
  ensure(canonical(directory) === directory, "请填写目录的真实路径");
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
    "请选择与已绑定项目相互独立的目录",
    403,
  );
  try {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    accessSync(directory, constants.R_OK | constants.W_OK | constants.X_OK);
  } catch {
    throw new Problem("请检查默认项目目录和读写权限");
  }
  const target = inspectDirectory(directory);
  ensure(target.directory === directory, "请填写目录的真实路径");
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
    throw new Problem("请检查默认项目内文件和目录的读取权限");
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
    `写入将超过默认项目的 ${quota} MB 空间配额，请清理文件或提高配额。`,
    413,
  );
}
