import type {
  ActionIntent,
  PolicyDecision,
  PolicyTarget,
  RunContext,
} from "../contracts/run.ts";
import { defaultProjectId } from "../contracts/project.ts";
import type { Item } from "../contracts/index.ts";
import {
  builtInWorkspace,
  containsPath,
  canonical,
} from "../workspaces/paths.ts";
import {
  credentialPath,
  effectTitles,
  strongestEffect,
  type Effect,
} from "./effects.ts";
import { operationRequires } from "../contracts/operations.ts";
import type { Store } from "../storage/index.ts";
import { defaultPermission } from "../contracts/permissions.ts";
import { resolveLocalPath } from "./paths.ts";
import { commandTargets } from "./command.ts";

const mutating: Record<string, true> = {
  change: true,
  delete: true,
  send: true,
  publish: true,
  pay: true,
  irreversible: true,
};

export function projectAt(
  store: Store,
  namespace: string | undefined,
  path: string,
): Item | undefined {
  const target = namespace ? path : canonical(path);
  return store
    .all("project")
    .filter(
      (project) =>
        project.binding &&
        project.directory &&
        (project.namespace ?? undefined) === (namespace ?? undefined),
    )
    .sort(
      (left, right) =>
        String(right.directory).length - String(left.directory).length,
    )
    .find((project) =>
      containsPath(String(project.directory), target, namespace),
    );
}

export function inWorkspace(
  run: RunContext,
  path: string,
  namespace?: string,
): boolean {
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
    return containsPath(workspace.root, path, workspace.namespace);
  }
  return containsPath(canonical(workspace.root), canonical(path));
}

function capabilityDenied(
  run: RunContext,
  intent: ActionIntent,
): PolicyDecision | undefined {
  if (
    run.capability.workspace === "none" &&
    (operationRequires(intent.tool, "workspace") || intent.command)
  )
    return {
      verdict: "deny",
      code: "workspace_capability",
      message: "This execution has no workspace permission",
    };
  if (intent.command && run.capability.workspace !== "shell")
    return {
      verdict: "deny",
      code: "shell_capability",
      message: "This execution cannot run shell commands",
    };
  const nonRead =
    intent.effect !== "read" ||
    intent.targets.some((target) => target.effect && target.effect !== "read");
  if (
    nonRead &&
    run.capability.workspace === "read" &&
    intent.targets.some((target) => target.kind === "path")
  )
    return {
      verdict: "deny",
      code: "read_only_workspace",
      message: "The current workspace is read-only",
    };
  if (
    operationRequires(intent.tool, "conversations") &&
    !run.capability.openConversations
  )
    return {
      verdict: "deny",
      code: "conversation_capability",
      message: "This execution cannot open conversations",
    };
  if (operationRequires(intent.tool, "tasks") && !run.capability.createTasks)
    return {
      verdict: "deny",
      code: "task_capability",
      message: "This execution cannot create tasks",
    };
  if (
    operationRequires(intent.tool, "subagents") &&
    !run.capability.spawnSubagents
  )
    return {
      verdict: "deny",
      code: "subagent_capability",
      message: "This execution cannot create subagents",
    };
  if (
    operationRequires(intent.tool, "identity") &&
    !run.capability.writeIdentity
  )
    return {
      verdict: "deny",
      code: "identity_capability",
      message: "This execution cannot change assistant state",
    };
  if (run.authority === "other" && nonRead)
    return {
      verdict: "deny",
      code: "shared_authority",
      message: "Only the owner can perform this operation",
    };
  return;
}

function workspaceBoundary(
  store: Store,
  run: RunContext,
  intent: ActionIntent,
  target: PolicyTarget | undefined,
  effect: Effect,
): PolicyDecision | undefined {
  if (!mutating[effect]) {
    if (effect === "credentials" && run.authority !== "owner")
      return {
        verdict: "deny",
        code: "credentials_authority",
        message: "Credential access requires the owner to start the request",
      };
    return;
  }
  if (target?.kind === "path") {
    const owner = projectAt(store, intent.namespace, target.value);
    if (owner && owner.id !== run.projectId)
      return {
        verdict: "deny",
        code: "project_workspace_required",
        message: `This path belongs to target project ${owner.title}; use that project's conversation or task`,
        route: { type: "open_work", projectId: owner.id },
      };
    if (inWorkspace(run, target.value, intent.namespace)) return;
    if (run.workspace?.isolated)
      return {
        verdict: "deny",
        code: "workspace_boundary",
        message: "Isolated work may only modify files inside its own copy",
      };
    if (run.mode === "plan")
      return {
        verdict: "deny",
        code: "read_only_mode",
        message: "Only reading and queries are allowed",
      };
    if (run.authority !== "owner")
      return {
        verdict: "deny",
        code: "workspace_boundary",
        message: "Only files inside the active workspace may be modified",
      };
    return {
      verdict: "ask",
      title: intent.approval || "修改工作区外文件",
    };
  }
  return;
}

export function verdictFor(
  mode: string | undefined,
  effect: Effect,
): PolicyDecision["verdict"] {
  const selected = mode || defaultPermission;
  if (effect === "login") return "deny";
  if (effect === "read") return "allow";
  if (selected === "plan") return "deny";
  if (selected === "full" || (selected === "auto" && effect === "change"))
    return "allow";
  return "ask";
}

function evaluateTarget(
  store: Store,
  run: RunContext,
  intent: ActionIntent,
  target?: PolicyTarget,
): PolicyDecision {
  const effect = target?.effect ?? intent.effect;
  if (effect === "login")
    return {
      verdict: "deny",
      code: "login",
      message: "Complete login yourself",
    };
  if (run.authority === "own" && run.projectId) {
    const project = store.get(run.projectId);
    if (project?.proactive === "off")
      return {
        verdict: "deny",
        code: "proactive_off",
        message: "Project proactive work is disabled",
      };
    if (project?.proactive === "learn" && effect !== "read")
      return {
        verdict: "deny",
        code: "proactive_learn",
        message: "This project allows autonomous reading only",
      };
  }
  const boundary = workspaceBoundary(store, run, intent, target, effect);
  if (boundary) return boundary;
  const workspace = run.workspace;
  if (
    run.mode === "auto" &&
    effect === "delete" &&
    target?.cleanup &&
    workspace &&
    !workspace.ssh &&
    !workspace.namespace &&
    target.value !== workspace.root &&
    (workspace.kind === "temp" ||
      (workspace.kind === "shared" &&
        workspace.projectId === defaultProjectId &&
        workspace.root === builtInWorkspace(store)))
  )
    return { verdict: "allow" };
  const raw = verdictFor(run.mode, effect);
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
      title: intent.approval || `请求${effectTitles[effect]}`,
    };
  return { verdict: "allow" };
}

export function evaluatePolicy(
  store: Store,
  run: RunContext,
  intent: ActionIntent,
  granted?: (effect: Effect) => boolean,
): PolicyDecision {
  const capability = capabilityDenied(run, intent);
  if (capability) return capability;
  const targets: (PolicyTarget | undefined)[] = [...intent.targets];
  if (!targets.some((target) => target?.effect === intent.effect))
    targets.push(undefined);
  const asks = new Map<Effect, string>();
  for (const target of targets) {
    const next = evaluateTarget(store, run, intent, target);
    if (next.verdict === "deny") return next;
    if (next.verdict === "ask")
      asks.set(target?.effect ?? intent.effect, next.title);
  }
  const titles = new Set<string>();
  for (const [effect, title] of asks) if (!granted?.(effect)) titles.add(title);
  return titles.size
    ? { verdict: "ask", title: [...titles].join("、") }
    : { verdict: "allow" };
}

export function classifyPaths(
  workspaceRoot: string | undefined,
  values: string[],
  effect: Effect,
  namespace?: string,
) {
  return values.filter(Boolean).flatMap((value) => {
    const path = namespace
      ? value
      : workspaceRoot
        ? canonical(resolveLocalPath(workspaceRoot, value))
        : canonical(value);
    const target = { kind: "path" as const, value: path, effect };
    return (credentialPath(value) || credentialPath(path)) &&
      effect !== "credentials"
      ? [target, { ...target, effect: "credentials" as const }]
      : [target];
  });
}

export function shellIntent(
  command: string,
  workspaceRoot: string,
  namespace?: string,
  tool = "bash",
) {
  const programs = new Set<string>();
  const raw = commandTargets(tool, command, workspaceRoot, namespace, programs);
  const targets = raw.flatMap((target) =>
    classifyPaths(undefined, [target.path], target.effect, namespace).map(
      (item) =>
        "cleanup" in target && target.cleanup && item.effect === "delete"
          ? { ...item, cleanup: true }
          : item,
    ),
  );
  return {
    effect: strongestEffect(targets.map((target) => target.effect)),
    targets,
    programs: [...programs],
  };
}
