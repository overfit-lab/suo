import {
  accessSync,
  constants,
  lstatSync,
  mkdirSync,
  opendirSync,
  realpathSync,
} from "node:fs";
import { join } from "node:path";
import { workspaceSettings as settings } from "../contracts/workspace.ts";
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

export function defaultWorkspace(
  store: Store,
): Workspace & { isDefault: true; binding: string } {
  const prefs = store.need("preferences");
  return {
    isDefault: true as const,
    directory: prefs.values[settings.directory] as string,
    identity: prefs.workspaceIdentity as string,
    binding: prefs.workspaceBinding as string,
  };
}

export function validateWorkspaceQuota(value: unknown) {
  ensure(
    typeof value === "string" &&
      /^[1-9]\d*$/.test(value) &&
      Number.isSafeInteger(Number(value) * settings.bytesPerMB),
    "请填写有效的空间配额，单位为 MB，最小为 1。",
  );
}

export function configureWorkspace(
  store: Store,
  values: Record<string, unknown>,
) {
  const builtIn = join(realpathSync(store.home), settings.folder);
  const input = values[settings.directory];
  const directory = input === "" ? builtIn : directoryPath(input);
  ensure(canonical(directory) === directory, "请填写目录的真实路径");
  if (directory !== builtIn) checkDirectory(store, directory);
  ensure(
    !store
      .all("project")
      .some(
        (project) => project.binding && overlaps(project.directory, directory),
      ),
    "请选择与已绑定项目相互独立的目录",
    403,
  );
  try {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    accessSync(directory, constants.R_OK | constants.W_OK | constants.X_OK);
  } catch {
    throw new Problem("请检查工作区位置和读写权限");
  }
  const target = inspectDirectory(directory);
  ensure(target.directory === directory, "请填写目录的真实路径");
  const previous = defaultWorkspace(store);
  return {
    values: { ...values, [settings.directory]: directory },
    workspaceIdentity: target.identity,
    workspaceBinding: sameDirectory(previous, target)
      ? previous.binding
      : uid("workspace"),
  };
}

export function initializeWorkspace(store: Store) {
  const prefs = store.prefs();
  if (prefs[settings.directory]) return;
  store.patch(
    "preferences",
    configureWorkspace(store, {
      [settings.quota]: String(settings.defaultQuotaMB),
      ...prefs,
      [settings.directory]: "",
    }),
  );
}

export function verifyDefaultWorkspace(store: Store, grant: Workspace) {
  const current = defaultWorkspace(store);
  ensure(
    current.binding === grant.binding &&
      sameDirectory(current, grant) &&
      sameDirectory(inspectDirectory(current.directory), current),
    "默认工作区已变化，请重新确认工作区位置",
    409,
  );
  return current.directory;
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
    throw new Problem("请检查默认工作区内文件和目录的读取权限");
  }
  return bytes;
}

export function checkWorkspaceGrowth(
  store: Store,
  grant: Workspace,
  growth: number,
) {
  if (!grant.isDefault || growth <= 0) return;
  const quota = store.prefs()[settings.quota];
  const remaining = Number(quota) * settings.bytesPerMB - growth;
  ensure(
    remaining >= 0 && workspaceUsage(grant.directory, remaining) <= remaining,
    `写入将超过默认工作区的 ${quota} MB 空间配额，请清理文件或提高配额。`,
    413,
  );
}
