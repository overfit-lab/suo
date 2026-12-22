import type { ActionIntent, PolicyDecision, RunContext } from "../contracts/run.ts";
import type { Item } from "../contracts/index.ts";
import { containsPath, canonical } from "../workspaces/paths.ts";
import { credentialPath, effectTitles, strongest, type Effect } from "./effects.ts";
import type { Store } from "../storage/index.ts";
import { defaultPermission } from "../contracts/permissions.ts";

const mutating: Record<string, true> = {
  change: true,
  delete: true,
  send: true,
  publish: true,
  pay: true,
  irreversible: true,
};

const workspaceTools: Record<string, true> = {
  read: true,
  write: true,
  edit: true,
  ls: true,
  find: true,
  grep: true,
  bash: true,
  process: true,
  workspace_guide: true,
  workspace_skill: true,
};

const identityTools: Record<string, true> = {
  memory_propose: true,
  memory_add: true,
  skill_learn: true,
  tree_evolve: true,
  rule_save: true,
  commitment_set: true,
  intention_create: true,
  schedule_create: true,
  schedule_update: true,
  schedule_cancel: true,
};

export function projectAt(store: Store, namespace: string | undefined, path: string): Item | undefined {
  const target = namespace ? path : canonical(path);
  return store
    .all("project")
    .filter(
      (project) =>
        project.binding &&
        project.directory &&
        (project.namespace ?? undefined) === (namespace ?? undefined),
    )
    .sort((left, right) => String(right.directory).length - String(left.directory).length)
    .find((project) => containsPath(String(project.directory), target));
}

export function inWorkspace(run: RunContext, path: string, namespace?: string): boolean {
  const workspace = run.workspace;
  if (!workspace) return false;
  if (namespace && workspace.namespace !== namespace) return false;
  if (workspace.ssh) {
    if (
      workspace.namespace &&
      namespace === workspace.namespace &&
      !path.startsWith("/") &&
      !path.startsWith("~") &&
      !path.split(/[\\/]/).includes("..")
    )
      return true;
    return containsPath(workspace.root, path);
  }
  return containsPath(canonical(workspace.root), canonical(path));
}

function capabilityDenied(run: RunContext, intent: ActionIntent): PolicyDecision | undefined {
  if (run.capability.workspace === "none" && (workspaceTools[intent.tool] || intent.command))
    return {
      verdict: "deny",
      code: "workspace_capability",
      message: "This execution has no workspace permission",
    };
  if (
    intent.command &&
    run.capability.workspace !== "shell"
  )
    return {
      verdict: "deny",
      code: "shell_capability",
      message: "This execution cannot run shell commands",
    };
  const pathAction = intent.targets.some((target) => target.kind === "path");
  if (pathAction && run.capability.workspace === "read" && intent.effect !== "read")
    return {
      verdict: "deny",
      code: "read_only_workspace",
      message: "The current workspace is read-only",
    };
  if (intent.tool === "open_conversation" && !run.capability.openConversations)
    return { verdict: "deny", code: "conversation_capability", message: "This execution cannot open conversations" };
  if (intent.tool === "create_task" && !run.capability.createTasks)
    return { verdict: "deny", code: "task_capability", message: "This execution cannot create tasks" };
  if ((intent.tool === "delegate" || intent.tool === "review") && !run.capability.spawnSubagents)
    return { verdict: "deny", code: "subagent_capability", message: "This execution cannot create subagents" };
  if (identityTools[intent.tool] && !run.capability.writeIdentity)
    return { verdict: "deny", code: "identity_capability", message: "This execution cannot change assistant state" };
  if (run.authority === "other" && intent.effect !== "read")
    return { verdict: "deny", code: "shared_authority", message: "Only the owner can perform this operation" };
  return;
}

function workspaceBoundary(
  store: Store,
  run: RunContext,
  intent: ActionIntent,
): PolicyDecision | undefined {
  if (!mutating[intent.effect]) {
    if (
      intent.effect === "credentials" &&
      run.authority !== "owner"
    )
      return {
        verdict: "deny",
        code: "credentials_authority",
        message: "Credential access requires the owner to start the request",
      };
    return;
  }
  for (const target of intent.targets) {
    if (target.kind !== "path") continue;
    const effect = target.effect ?? intent.effect;
    if (!mutating[effect]) continue;
    const owner = projectAt(store, intent.namespace, target.value);
    if (owner && owner.id !== run.projectId)
      return {
        verdict: "deny",
        code: "project_workspace_required",
        message: `This path belongs to target project ${owner.title}; use that project's conversation or task`,
        route: { type: "open_work", projectId: owner.id },
      };
    if (inWorkspace(run, target.value, intent.namespace)) continue;
    return {
      verdict: "deny",
      code: "workspace_boundary",
      message: run.workspace?.isolated
        ? "Isolated work may only modify files inside its own copy"
        : "Only files inside the active workspace may be modified",
    };
  }
  return;
}

export function verdictFor(mode: string | undefined, effect: Effect): PolicyDecision["verdict"] {
  const selected = mode || defaultPermission;
  if (effect === "login")
    return "deny";
  if (effect === "read") return "allow";
  if (selected === "plan") return "deny";
  if (selected === "full" || (selected === "auto" && effect === "change"))
    return "allow";
  return "ask";
}

export function evaluatePolicy(
  store: Store,
  run: RunContext,
  intent: ActionIntent,
): PolicyDecision {
  if (intent.effect === "login")
    return { verdict: "deny", code: "login", message: "Complete login yourself" };
  const capability = capabilityDenied(run, intent);
  if (capability) return capability;
  if (run.authority === "own" && run.projectId) {
    const project = store.get(run.projectId);
    if (project?.proactive === "off")
      return {
        verdict: "deny",
        code: "proactive_off",
        message: "Project proactive work is disabled",
      };
    if (project?.proactive === "learn" && intent.effect !== "read")
      return {
        verdict: "deny",
        code: "proactive_learn",
        message: "This project allows autonomous reading only",
      };
  }
  const boundary = workspaceBoundary(store, run, intent);
  if (boundary) return boundary;
  const raw = verdictFor(run.mode, intent.effect);
  if (raw === "deny")
    return {
      verdict: "deny",
      code: "read_only_mode",
      message:
        run.mode === "plan"
          ? "Only reading and queries are allowed"
          : "This operation is not allowed",
    };
  if (raw === "ask")
    return {
      verdict: "ask",
      title: intent.approval || `请求${effectTitles[intent.effect]}`,
    };
  return { verdict: "allow" };
}

export function classifyPaths(
  workspaceRoot: string | undefined,
  values: string[],
  effect: Effect,
  namespace?: string,
) {
  return values
    .filter(Boolean)
    .map((value) => {
      const path = namespace
        ? value
        : workspaceRoot
          ? canonical(resolveAgainst(workspaceRoot, value))
          : canonical(value);
      return {
        kind: "path" as const,
        value: path,
        effect: credentialPath(path) ? ("credentials" as Effect) : effect,
      };
    });
}

function resolveAgainst(root: string, value: string): string {
  if (value.startsWith("/") || /^[A-Za-z]:[\\/]/.test(value)) return value;
  return `${root.replace(/[\\/]+$/, "")}/${value}`;
}

export function shellIntent(
  command: string,
  workspaceRoot: string,
  namespace?: string,
): { effect: Effect; targets: ActionIntent["targets"] } {
  const raw = shellTargets(command, workspaceRoot);
  const targets = raw.map((target) => ({
    kind: "path" as const,
    value: namespace ? target.path : canonical(target.path),
    effect: target.effect,
  }));
  return { effect: strongest(raw.map((target) => target.effect)), targets };
}

import { shellTargets } from "./shell.ts";
