import {
  defaultPermission,
  type PermissionMode,
} from "../contracts/permissions.ts";
import { ensure, type Store } from "../storage/index.ts";
import type { Item } from "../contracts/index.ts";
import { strongest, type Effect } from "./effects.ts";
import { shellTargets } from "./shell.ts";
import { canonical, type Workspace } from "./directories.ts";
import { projectLookup } from "./projects.ts";
import type { WorkspacePlan } from "./workspace.ts";

export type ActionGrant = {
  effect?: Effect;
  workspace?: Workspace;
  external?: boolean;
  scope?: Record<string, unknown>;
};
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
  const selected =
    !!backend &&
    (!worker || worker.permissionRevision === revision) &&
    (chat.backend || store.prefs()["agent.default"]) === backend;
  return (): PermissionMode | undefined => {
    const current = store.need(chat.id, "chat");
    if (
      !selected ||
      (current.agentRevision ?? 0) !== revision ||
      current.archived
    )
      return;
    const mode: PermissionMode = chat.permission || defaultPermission;
    return mode;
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
  const root = (path: string) => project(path)?.directory;
  const current = root(directory);
  for (const path of new Set(paths)) {
    const owner = root(canonical(path));
    ensure(!owner || owner === current, "Modify the target project from a chat in that project", 403);
  }
}

export function commandEffect(
  store: Store,
  directory: string,
  command: string,
  namespace?: string,
) {
  const targets = shellTargets(command, directory);
  if (namespace) {
    checkProjectTargets(
      store,
      directory,
      targets.filter(({ effect }) => effect !== "read").map(({ path }) => path),
      namespace,
    );
  }
  return strongest(targets.map((target) => target.effect));
}

export function verdict(mode: PermissionMode | undefined, effect: Effect) {
  ensure(effect !== "login", "Complete login yourself", 403);
  if (!mode) return "ask";
  if (effect === "read") return "allow";
  ensure(mode !== "plan", "Only reading and queries are allowed", 403);
  if (mode === "full" || (mode === "auto" && effect === "change"))
    return "allow";
  return "ask";
}
