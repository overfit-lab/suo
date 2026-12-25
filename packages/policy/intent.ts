import type { ActionIntent, RunContext } from "../contracts/run.ts";
import { operationSpec } from "../contracts/operations.ts";
import { ensure } from "../storage/index.ts";
import type { WorkspaceRef } from "../contracts/workspace.ts";
import { strongestEffect, type Effect } from "./effects.ts";
import { classifyPaths, shellIntent } from "./engine.ts";

export type ActionGrant = {
  effect?: Effect;
  workspace?: WorkspaceRef;
  external?: boolean;
  scope: Record<string, unknown>;
};

export type ActionPolicy = {
  approval?: string | ((args: Record<string, unknown>) => string | undefined);
  external?: boolean;
  effect?: Effect | ((args: Record<string, unknown>) => Effect);
  shell?: boolean | "read";
  read?: boolean;
  confirm?: boolean;
  targets?: (
    args: Record<string, unknown>,
    workspace: WorkspaceRef | undefined,
  ) => string[];
  directory?: string;
  namespace?: string;
};

export function normalizeActionPolicy(
  name: string,
  policy: ActionPolicy = {},
): ActionPolicy {
  const spec = operationSpec(name);
  if (!spec || policy.external) return policy;
  return {
    ...policy,
    read: spec.readOnly,
    effect: spec.dynamicEffect ? (policy.effect ?? spec.effect) : spec.effect,
    shell: spec.shell ?? policy.shell,
    confirm: spec.confirm ?? policy.confirm,
  };
}

function toolPaths(
  args: Record<string, unknown>,
  policy: ActionPolicy,
  workspace: WorkspaceRef | undefined,
) {
  if (policy.targets) return policy.targets(args, workspace);
  const result: string[] = [];
  for (const [key, value] of Object.entries(args)) {
    if (
      typeof value === "string" &&
      /(?:^|_)(?:path|file|directory|dir)$/i.test(key)
    )
      result.push(value);
  }
  return result;
}

export function buildIntent(
  run: RunContext,
  name: string,
  details: Record<string, unknown>,
  policy: ActionPolicy,
): { intent: ActionIntent; effect: Effect; shell: boolean } {
  const args =
    details.args && typeof details.args === "object"
      ? (details.args as Record<string, unknown>)
      : {};
  const workspace = run.workspace;
  const effectFactory =
    typeof policy.effect === "function" ? policy.effect(args) : policy.effect;
  const baseEffect: Effect = effectFactory ?? (policy.read ? "read" : "change");
  const shell = !!policy.shell;
  if (shell) {
    const command = typeof args.command === "string" ? args.command : "";
    ensure(
      workspace,
      "Select a connected workspace before running commands",
      403,
    );
    const parsed = shellIntent(
      command,
      workspace.root,
      workspace.namespace,
      name,
    );
    const effect = parsed.effect;
    const targets = parsed.targets;
    return {
      intent: {
        tool: name,
        verb: name,
        effect,
        targets,
        programs: parsed.programs,
        directory: workspace.root,
        namespace: workspace.namespace,
        command,
        external: policy.external,
        confirm: policy.confirm,
      },
      effect,
      shell: true,
    };
  }
  const rawPaths = toolPaths(args, policy, workspace);
  const targets = workspace
    ? classifyPaths(workspace.root, rawPaths, baseEffect, workspace.namespace)
    : [];
  const effect = strongestEffect([
    baseEffect,
    ...targets.map((target) => target.effect),
  ]);
  const approval =
    typeof policy.approval === "function"
      ? policy.approval(args)
      : policy.approval;
  return {
    intent: {
      tool: name,
      verb: name,
      effect,
      targets,
      directory: workspace?.root ?? policy.directory,
      namespace: workspace?.namespace ?? policy.namespace,
      external: policy.external,
      approval,
      confirm: policy.confirm,
    },
    effect,
    shell: false,
  };
}
