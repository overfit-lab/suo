import { realpathSync } from "node:fs";
import { dirname, basename, join } from "node:path";
import {
  defaultPermission,
  type PermissionMode,
} from "../contracts/permissions.ts";
import { ensure, type Store } from "../storage/index.ts";
import type { Item } from "../contracts/index.ts";
import { strongest, type Effect } from "./effects.ts";
import { shellTargets } from "./shell.ts";
import { containsPath, type Workspace } from "./projects.ts";
import type { WorkspacePlan } from "./workspace.ts";

export type ActionGrant = { workspace?: Workspace; external?: boolean };
export type ActionPolicy = {
  approval?: string;
  workspace?: WorkspacePlan;
  external?: boolean;
  effect?: Effect;
  shell?: boolean;
  mode?: PermissionMode;
};

export function runPermission(
  store: Store,
  chat: Item,
  backend: string,
  worker?: Item,
) {
  const revision = chat.agentRevision ?? 0;
  const selected =
    backend?.startsWith("pi/") &&
    (!worker || worker.permissionRevision === revision) &&
    (chat.backend || store.prefs()["agent.default"]) === backend;
  return (): PermissionMode | undefined => {
    if (!selected) return;
    const current = store.need(chat.id, "chat");
    if (
      (current.agentRevision ?? 0) === revision &&
      !current.archived &&
      !current.detached
    )
      return chat.permission || defaultPermission;
  };
}

function canonical(path: string) {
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
export function checkProjectTargets(
  store: Store,
  directory: string,
  paths: string[],
) {
  if (!paths.length) return;
  const roots = store
    .all("project")
    .filter((project) => project.binding && project.directory)
    .map((project) => project.directory as string)
    .sort((left, right) => right.length - left.length);
  const project = (path: string) =>
    roots.find((root) => containsPath(root, path));
  const current = project(directory);
  if (!roots.length || (roots.length === 1 && current)) return;
  for (const path of new Set(paths)) {
    const owner = project(canonical(path));
    ensure(!owner || owner === current, "请在目标项目的聊天中修改该项目", 403);
  }
}

export function commandEffect(
  store: Store,
  directory: string,
  command: string,
) {
  const targets = shellTargets(command, directory);
  checkProjectTargets(
    store,
    directory,
    targets.filter(({ effect }) => effect !== "read").map(({ path }) => path),
  );
  return strongest(targets.map((target) => target.effect));
}

export function verdict(mode: PermissionMode | undefined, effect: Effect) {
  ensure(effect !== "login", "请亲自完成登录", 403);
  if (!mode) return "ask";
  if (effect === "read") return "allow";
  ensure(mode !== "plan", "Plan 仅允许读取和查询", 403);
  if (mode === "full" || (mode === "auto" && effect === "change"))
    return "allow";
  return "ask";
}
