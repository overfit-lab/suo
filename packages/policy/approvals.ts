import { actionScope, allowed, sign } from "./norms.ts";
import { evaluatePolicy, classifyPaths, shellIntent } from "./engine.ts";
import { expireApproval } from "./expire.ts";
import { waitForOwner } from "./native.ts";
import { enqueue } from "../events/index.ts";
import { finishAction } from "../events/outcomes.ts";
import type { Life } from "../core/life.ts";
import { err } from "../core/problem.ts";
import { trustHostKey } from "../host/ssh.ts";
import { ensure, Problem, digest, type Store } from "../storage/index.ts";
import type { Item } from "../contracts/index.ts";
import type { ActionIntent, PolicyDecision, RunContext } from "../contracts/run.ts";
import type { WorkspaceRef } from "../workspaces/types.ts";
import { effectTitles, type Effect } from "./effects.ts";
import { operationSpec } from "../contracts/operations.ts";
import { approvalExpiresAt } from "../contracts/approvals.ts";
import type { PermissionMode } from "../contracts/permissions.ts";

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

function checkApproval(work: Life, conversationId: string, type: string, details: unknown) {
  ensure(
    work.tree.decide("approval", type, conversationId, { action: details }).approval ===
      "ask",
    "Behavior tree denied this permission request",
    403,
  );
}

export function approval(
  this: Life,
  conversationId: string,
  type: string,
  title: string,
  details: unknown,
) {
  checkApproval(this, conversationId, type, details);
  const row = this.s.put("approval", {
    conversationId,
    title,
    type,
    details,
    status: "pending",
    hash: digest(details),
    expires: approvalExpiresAt(type, details),
  });
  enqueue(this.s, conversationId, {
    kind: "approval.created",
    id: row.id,
    source: "approval",
    title,
  });
  this.s.emit("approval.created", conversationId, row.id);
  return row;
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

function buildIntent(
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
  const baseEffect: Effect =
    effectFactory ?? (policy.read ? "read" : policy.shell ? "change" : "change");
  const shell = !!policy.shell;
  if (shell) {
    const command = typeof args.command === "string" ? args.command : "";
    ensure(
      workspace,
      "Select a connected workspace before running commands",
      403,
    );
    const parsed = shellIntent(command, workspace.root, workspace.namespace, name);
    const effect = parsed.effect;
    const targets = parsed.targets;
    return {
      intent: {
        tool: name,
        verb: name,
        effect,
        targets,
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
  const effect = targets.reduce<Effect>(
    (current, target) => {
      const next = target.effect ?? baseEffect;
      return effectiveRank(next) > effectiveRank(current) ? next : current;
    },
    baseEffect,
  );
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

function effectiveRank(effect: Effect) {
  const ranks: Record<Effect, number> = {
    read: 0,
    change: 1,
    irreversible: 2,
    delete: 3,
    send: 4,
    publish: 5,
    pay: 6,
    credentials: 7,
    login: 8,
  };
  return ranks[effect];
}

function policyDecision(
  decision: PolicyDecision,
  required: boolean,
  program: string | undefined,
  normAllowed: boolean,
  trusted: boolean,
  confirm: boolean,
  mode: string | undefined,
  title: string,
): PolicyDecision {
  if (decision.verdict === "deny") return decision;
  if (required || program === "ask")
    return { verdict: "ask", title: decision.verdict === "ask" ? decision.title : "Confirm this operation" };
  let result: PolicyDecision = decision;
  if (result.verdict === "ask" && normAllowed && trusted)
    result = { verdict: "allow" };
  if (result.verdict === "allow" && confirm && mode !== "full")
    return {
      verdict: "ask",
      title: decision.verdict === "ask" ? decision.title : title,
    };
  return result;
}

export async function checkAction(
  this: Life,
  run: RunContext,
  name: string,
  details: Record<string, unknown>,
  signal: AbortSignal,
  policy: ActionPolicy = {},
): Promise<ActionGrant> {
  policy = normalizeActionPolicy(name, policy);
  const workspace = run.workspace;
  const built = buildIntent(run, name, details, policy);
  const { intent, effect, shell } = built;
  if (policy.read && effect === "credentials")
    throw new Problem("Hidden paths and credentials are not accessible", 403);
  ensure(
    policy.shell !== "read" || effect === "read",
    run.mode === "plan"
      ? "Only reading and queries are allowed"
      : "The current workspace is read-only",
    403,
  );
  const scope = actionScope(
    this.s,
    { ...details, name },
    effect,
    shell,
    run.authority,
  );
  const action = {
    runId: run.runId,
    ...(run.taskId ? { taskId: run.taskId } : {}),
    ...(run.messageId ? { messageId: run.messageId } : {}),
    ...details,
    ...scope,
    ...(shell ? { shell: true } : {}),
    effect,
    targets: intent.targets,
    name,
    ...(intent.confirm ? { confirm: true } : {}),
  };
  const required = this.tree
    .evaluate("before_action", name, run.conversationId ?? "", { action })
    .some((check) => check.result.plan.some((step) => step.type === "ask"));
  const project =
    typeof scope.projectId === "string" ? this.s.get(scope.projectId) : undefined;
  const normAllowed = !!(
    scope.persistent &&
    effect &&
    project &&
    allowed(this.s, project, effect)
  );
  const trusted = run.authority !== "other";
  let decision = evaluatePolicy(this.s, run, intent);
  decision = policyDecision(
    decision,
    required,
    typeof scope.program === "string" ? scope.program : undefined,
    normAllowed,
    trusted,
    !!intent.confirm,
    run.mode,
    intent.approval || `请求${effectTitles[effect]}`,
  );
  if (decision.verdict === "deny") throw new Problem(decision.message, 403);

  const externalAllowed =
    policy.external &&
    run.mode === "full" &&
    decision.verdict === "allow" &&
    trusted &&
    !required &&
    scope.program !== "ask";
  if (policy.external) {
    if (!externalAllowed) checkApproval(this, run.conversationId ?? "main", "mcp", action);
    return {
      effect,
      workspace,
      external: externalAllowed,
      scope,
    };
  }

  let approved = decision.verdict === "allow";
  if (!approved) {
    const row = await waitForOwner(
      this,
      run,
      decision.verdict === "ask" ? decision.title : name,
      action,
      signal,
    );
    signal.throwIfAborted();
    if (row.status === "expired") throw new Problem("Approval expired", 408);
    ensure(row.status === "approved", "Operation was not authorized", 403);
    const current = actionScope(
      this.s,
      { ...details, name },
      effect,
      shell,
      run.authority,
    );
    ensure(
      current.authority === scope.authority &&
        current.binding === scope.binding &&
        current.projectId === scope.projectId,
      "Project authorization updated; confirm again",
      409,
    );
    this.tree.evaluate("before_action", name, run.conversationId ?? "", { action });
    if (shell && workspace) {
      const after = shellIntent(
        String((details.args as { command?: unknown } | undefined)?.command ?? ""),
        workspace.root,
        workspace.namespace,
        name,
      );
      ensure(after.effect === effect, "A project referenced by the command updated; confirm again", 409);
    }
    approved = true;
  }
  if (approved && (policy.approval || policy.external))
    checkApproval(
      this,
      run.conversationId ?? "main",
      policy.external ? "mcp" : "native",
      action,
    );
  return { effect, workspace, scope };
}

export function requestMcp(
  this: Life,
  op: Item,
  details: Record<string, unknown>,
  cell?: AbortSignal,
) {
  const a = this.s.tx(() => {
    const approval = this.approval(op.conversationId, "mcp", op.title, {
      ...details,
      operationId: op.id,
    });
    this.s.patch(op.id, { status: "waiting_approval", approval: approval.id });
    return approval;
  });
  if (!cell) return { status: "pending_approval", id: a.id };
  return new Promise<unknown>((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      this.waiting.delete(a.id);
      cell.removeEventListener("abort", cancel);
    };
    const cancel = () => {
      cleanup();
      expireApproval(this.s, a);
      reject(cell.reason);
    };
    const timer = setTimeout(() => {
      cleanup();
      expireApproval(this.s, a);
      reject(new Problem("Approval expired", 408));
    }, Math.max(0, a.expires - Date.now()));
    timer.unref();
    this.waiting.set(a.id, (allowed, result) => {
      cleanup();
      if (allowed && result !== undefined) resolve(JSON.parse(String(result)));
      else reject(new Problem(result || "Connected tool was not approved", 403));
    });
    if (cell.aborted) cancel();
    else cell.addEventListener("abort", cancel, { once: true });
  });
}

export async function decide(
  this: Life,
  id: string,
  allow: boolean,
  hash: string,
  revision: number,
  choice: { persist?: boolean } = {},
) {
  const a = this.s.need(id, "approval");
  ensure(
    a.status === "pending" &&
      a.expires > Date.now() &&
      a.revision === revision &&
      a.hash === hash &&
      digest(a.details) === hash,
    "Approval expired or its content changed",
    409,
  );
  const d = a.details as Record<string, unknown>;
  if (allow) checkApproval(this, a.conversationId, a.type, d);
  const operation = this.s.tx(() => {
    if (allow && d.projectId && d.binding && (choice.persist || a.type === "mcp"))
      ensure(
        this.s.get(String(d.projectId))?.binding === d.binding,
        "Project authorization changed",
        409,
      );
    if (allow && choice.persist) sign(this.s, a);
    if (allow && d.hostKey && typeof d.hostKey === "object")
      trustHostKey(
        this.s,
        d.hostKey as {
          target: string;
          port: number;
          fingerprint: string;
          keyType?: string;
          publicKey?: string;
        },
      );
    this.s.patch(id, { status: allow ? "approved" : "denied" }, revision);
    if (a.type === "mcp" && d.operationId) {
      const pending = this.s.need(String(d.operationId), "operation");
      ensure(
        pending.approval === id &&
          pending.status === "waiting_approval" &&
          pending.conversationId === a.conversationId,
        "The operation for this approval is no longer valid",
        409,
      );
      return allow
        ? this.s.patch(pending.id, { status: "running" })
        : finishAction(this.s, pending, "denied");
    }
    ensure(!allow || a.type === "native", "Missing execution record");
  });
  if (a.type === "native") {
    this.waiting.get(id)?.(allow);
    return { allowed: allow };
  }
  if (!allow) {
    this.waiting.get(id)?.(false);
    return this.s.add(a.conversationId, "system", `Denied "${a.title}"`);
  }
  if (a.type === "mcp") {
    ensure(operation, "Missing execution record");
    return { result: await invokeMcp(this, operation, d, a) };
  }
  throw new Problem("Approval type not found");
}

export async function invokeMcp(
  work: Life,
  op: Item,
  details: Record<string, unknown> & { name?: string; connector?: string; args?: unknown; hash?: string },
  approval?: Item,
) {
  const name = String(details.name ?? "");
  const connector = String(details.connector ?? "");
  const args = details.args;
  const hash = String(details.hash ?? "");
  let result: string;
  try {
    if (approval)
      work.tree.evaluate("before_action", name, op.conversationId, { action: details });
    result = await work.mcp.call(connector, name, args as never, hash);
    work.s.tx(() => {
      finishAction(work.s, op, "completed", { result });
      if (approval)
        work.s.add(
          op.conversationId,
          "system",
          `Executed ${approval.title}\n${result.slice(0, 3000)}`,
        );
    });
  } catch (error) {
    work.s.tx(() => finishAction(work.s, op, "needs_review", { error: err(error) }));
    if (approval) work.waiting.get(approval.id)?.(false, err(error));
    throw error;
  }
  await work.afterAction(op);
  if (approval) work.waiting.get(approval.id)?.(true, result);
  return result;
}
