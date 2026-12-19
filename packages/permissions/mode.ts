import {
  defaultPermission,
  type PermissionMode,
} from "../contracts/permissions.ts";
import { ensure, type Store } from "../storage/index.ts";
import type { Item } from "../contracts/index.ts";
import { strongest, type Effect } from "./effects.ts";
import { shellTargets } from "./shell.ts";
import { canonical, containsPath, type Workspace } from "./directories.ts";
import { projectLookup } from "./projects.ts";
import { defaultWorkspace } from "./defaultWorkspace.ts";
import type { WorkspacePlan } from "./workspace.ts";

export type ActionGrant = { workspace?: Workspace; external?: boolean };
export type ActionPolicy = {
  approval?: string;
  workspace?: WorkspacePlan;
  external?: boolean;
  effect?: Effect;
  shell?: boolean | "read";
  mode?: PermissionMode;
};

export function runPermission(
  store: Store,
  chat: Item,
  backend: string,
  worker?: Item,
) {
  const revision = chat.agentRevision ?? 0;
  const project = worker?.relation === "project";
  const selected =
    !!backend &&
    (!worker ||
      (project ? worker.targetRevision : worker.permissionRevision) ===
        revision) &&
    (chat.backend || store.prefs()["agent.default"]) === backend;
  return (): PermissionMode | undefined => {
    const current = store.need(chat.id, "chat");
    const origin = project ? store.need(worker.chat, "chat") : undefined;
    if (
      !selected ||
      (current.agentRevision ?? 0) !== revision ||
      current.archived
    )
      return;
    const mode: PermissionMode = chat.permission || defaultPermission;
    if (!origin) return mode;
    const source: PermissionMode = origin.permission || defaultPermission;
    if (mode === "plan" || source === "plan") return "plan";
    if (mode === "ask" || source === "ask") return "ask";
    return mode === "full" ? source : mode;
  };
}

export function checkProjectTargets(
  store: Store,
  directory: string,
  paths: string[],
  namespace?: string,
) {
  if (!paths.length) return;
  const project = projectLookup(store, namespace);
  const home = defaultWorkspace(store).directory;
  const root = (path: string) =>
    !namespace && containsPath(home, path) ? home : project(path)?.directory;
  const current = root(directory);
  for (const path of new Set(paths)) {
    const owner = root(canonical(path));
    ensure(!owner || owner === current, "请在目标项目的聊天中修改该项目", 403);
  }
}

export function commandEffect(
  store: Store,
  directory: string,
  command: string,
  namespace?: string,
) {
  const targets = shellTargets(command, directory);
  checkProjectTargets(
    store,
    directory,
    targets.filter(({ effect }) => effect !== "read").map(({ path }) => path),
    namespace,
  );
  return strongest(targets.map((target) => target.effect));
}

export function verdict(mode: PermissionMode | undefined, effect: Effect) {
  ensure(effect !== "login", "请亲自完成登录", 403);
  if (!mode) return "ask";
  if (effect === "read") return "allow";
  ensure(mode !== "plan", "当前仅支持读取和查询", 403);
  if (mode === "full" || (mode === "auto" && effect === "change"))
    return "allow";
  return "ask";
}
