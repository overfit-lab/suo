import { actionScope, allowed, sign } from "./norms.ts";
import { effectTitles } from "./effects.ts";
import { directoryPermission } from "../contracts/workspace.ts";
import {
  checkWorkspaceRules,
  approveWorkspace,
  type WorkspaceChoice,
} from "./workspace.ts";
import {
  commandEffect,
  verdict,
  type ActionPolicy,
  type ActionGrant,
} from "./mode.ts";
import { expireApproval } from "./expire.ts";
import { enqueue } from "../events/index.ts";
import { finishAction } from "../events/outcomes.ts";
import type { Life } from "../core/life.ts";
import { err } from "../core/problem.ts";
import { trustHostKey } from "../host/ssh.ts";
import { ensure, Problem, digest } from "../storage/index.ts";
import type { Item } from "../contracts/index.ts";
function checkApproval(work: Life, chat: string, type: string, details: any) {
  ensure(
    work.tree.decide("approval", type, chat, { action: details }).approval ===
      "ask",
    "Behavior tree denied this permission request",
    403,
  );
}
export function approval(
  this: Life,
  chat: string,
  type: string,
  title: string,
  details: any,
) {
  checkApproval(this, chat, type, details);
  const row = this.s.put("approval", {
    chat,

    title,
    type,
    details,
    status: "pending",
    hash: digest(details),
    expires:
      Date.now() +
      (type === "native" || details.source === "code_mode" ? 120000 : 86400000),
  });
  enqueue(this.s, chat, {
    kind: "approval.created",
    id: row.id,
    source: "approval",
    title,
    notice: {
      title: `需要审批 · ${title}`,
      body: title,
      approval: row.id,
    },
  });

  return row;
}
export async function checkAction(
  this: Life,
  chat: string,
  name: string,
  details: Record<string, unknown>,
  signal: AbortSignal,
  policy: ActionPolicy = {},
): Promise<ActionGrant> {
  const plan = policy.workspace;
  const workspace = plan && "request" in plan ? plan.request : undefined;
  const evaluateEffect = () =>
    policy.shell
      ? commandEffect(
          this.s,
          String(details.directory),
          (details.args as { command: string }).command,
          details.namespace as string | undefined,
        )
      : policy.effect;
  const effect = evaluateEffect();
  ensure(
    policy.shell !== "read" || effect === "read",
    policy.mode === "plan" ? "Only reading and queries are allowed" : "The current workspace is read-only",
    403,
  );
  const scope = actionScope(
    this.s,
    chat,
    { ...details, name },
    effect,
    !!policy.shell,
  );
  const action = {
    ...details,
    ...scope,
    ...(policy.shell ? { shell: true } : {}),
    ...(effect ? { effect } : {}),
    name,
    ...(workspace ? { workspace, directory: workspace.target?.directory } : {}),
  };
  const checks = this.tree.evaluate("before_action", name, chat, { action });
  if (workspace) {
    if (workspace.task) checkWorkspaceRules(this, chat, action);
    const declined = "The user denied access to this directory; stop requesting and explain the situation";
    ensure(
      !this.s
        .byStatus("approval", "denied", chat)
        .some(
          ({ details: prior }) =>
            prior.workspace &&
            prior.runId === details.runId &&
            (!prior.directory ||
              !action.directory ||
              prior.directory === action.directory),
        ),
      declined,
      403,
    );
    const row = await waitForOwner(
      this,
      chat,
      directoryPermission.title,
      action,
      signal,
    );
    signal.throwIfAborted();
    ensure(
      row.status === "approved" && row.workspaceGrant,
      row.status === "denied" ? declined : "Directory request expired",
      403,
    );
    return { workspace: row.workspaceGrant };
  }
  const required = checks.some((check) =>
    check.result.plan.some((step) => step.type === "ask"),
  );
  if (policy.approval || policy.external) {
    const decision = verdict(policy.mode, effect ?? "irreversible");
    const norm =
      scope.persistent &&
      effect &&
      allowed(this.s, this.s.need(scope.projectId), effect);
    const trusted = scope.authority !== "other";
    if (
      !required &&
      scope.program !== "ask" &&
      trusted &&
      (decision === "allow" ||
        (policy.mode && (norm || scope.program === "allow")))
    ) {
      checkApproval(this, chat, policy.external ? "mcp" : "native", action);
      return { effect, external: policy.external, scope };
    }
  }
  if (!policy.external && (policy.approval || required)) {
    const row = await waitForOwner(
      this,
      chat,
      policy.shell && effect
        ? `请求${effectTitles[effect]}`
        : policy.approval || `确认执行 ${name}`,
      action,
      signal,
    );
    signal.throwIfAborted();
    ensure(row.status === "approved", "Operation was not authorized", 403);
    const current = actionScope(
      this.s,
      chat,
      { ...details, name },
      effect,
      !!policy.shell,
    );
    ensure(
      current.authority === scope.authority &&
        current.binding === scope.binding &&
        current.projectId === scope.projectId,
      "Project authorization updated; confirm again",
      409,
    );
    this.tree.evaluate("before_action", name, chat, { action });
    if (policy.shell)
      ensure(
        evaluateEffect() === effect,
        "A project referenced by the command updated; confirm again",
        409,
      );
  }
  return {
    effect,
    workspace: plan && "grant" in plan ? plan.grant : undefined,
    scope,
  };
}
export async function nativeApproval(
  this: Life,
  chat: string,
  title: string,
  details: unknown,
  signal: AbortSignal,
) {
  return (
    (await waitForOwner(this, chat, title, details, signal)).status ===
    "approved"
  );
}
function waitForOwner(
  work: Life,
  chat: string,
  title: string,
  details: unknown,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const a = work.approval(chat, "native", title, details ?? {});
  return new Promise<Item>((resolve) => {
    const done = () => {
      work.waiting.delete(a.id);
      clearTimeout(timer);
      signal.removeEventListener("abort", expire);
      resolve(work.s.need(a.id, "approval"));
      work.behaviors.get(signal)?.wake();
    };
    const expire = () => {
      expireApproval(work.s, a);
      done();
    };
    const timer = setTimeout(expire, a.expires - Date.now());
    work.waiting.set(a.id, done);
    if (signal.aborted) expire();
    else signal.addEventListener("abort", expire, { once: true });
  });
}
export async function afterAction(this: Life, operation: Item) {
  const { chat, id, title: name, decisionId } = operation;
  try {
    await this.post(
      chat,
      { id, kind: name, action: { name, status: "completed" } },
      "after_action",
      decisionId ? this.active.get(decisionId) : undefined,
    );
  } catch (error) {
    this.s.inbox(chat, "操作已完成，后续规则未能执行", err(error), {
      ref: id,
    });
  }
}
// Direct calls return a durable receipt. A live JS cell can instead await
// the same decision and consume the result of the single remote invocation.
export function requestMcp(
  this: Life,
  op: Item,
  details: Record<string, unknown>,
  cell?: AbortSignal,
) {
  const a = this.s.tx(() => {
    const approval = this.approval(op.chat, "mcp", op.title, {
      ...details,
      operationId: op.id,
    });
    this.s.patch(op.id, {
      status: "waiting_approval",
      approval: approval.id,
    });
    return approval;
  });
  if (!cell) return { status: "pending_approval", id: a.id };
  return new Promise<unknown>((resolve, reject) => {
    const cancel = () => {
      expireApproval(this.s, a);
      this.waiting.delete(a.id);
      reject(cell.reason);
    };
    this.waiting.set(a.id, (allowed, result) => {
      this.waiting.delete(a.id);
      cell.removeEventListener("abort", cancel);
      if (allowed && result !== undefined) resolve(JSON.parse(result));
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
  choice: WorkspaceChoice = {},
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
  const d = a.details;
  if (allow) checkApproval(this, a.chat, a.type, d);
  const operation = this.s.tx(() => {
    const workspaceGrant =
      allow && a.type === "native" && d.workspace
        ? approveWorkspace(this, a, choice)
        : undefined;
    if (allow && d.projectId && d.binding && (choice.persist || a.type === "mcp"))
      ensure(
        this.s.get(d.projectId)?.binding === d.binding,
        "Project authorization changed",
        409,
      );
    if (allow && choice.persist) sign(this.s, a);
    if (allow && d.hostKey) trustHostKey(this.s, d.hostKey);
    this.s.patch(
      id,
      {
        status: allow ? "approved" : "denied",
        workspaceGrant,
      },
      revision,
    );
    if (a.type === "mcp" && d.operationId) {
      const pending = this.s.need(d.operationId, "operation");
      ensure(
        pending.approval === id &&
          pending.status === "waiting_approval" &&
          pending.chat === a.chat,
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
    return this.s.add(a.chat, "system", `Denied "${a.title}"`);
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
  details: Record<string, any>,
  approval?: Item,
) {
  const { chat } = op;
  const { name, connector, args, hash } = details;
  let result: string;
  try {
    if (approval)
      work.tree.evaluate("before_action", name, chat, { action: details });
    result = await work.mcp.call(connector, name, args, hash);
    work.s.tx(() => {
      finishAction(work.s, op, "completed", { result });
      if (approval)
        work.s.add(
          chat,
          "system",
          `Executed ${approval.title}\n${result.slice(0, 3000)}`,
        );
    });
  } catch (e) {
    work.s.tx(() => {
      finishAction(work.s, op, "needs_review", { error: err(e) });
      work.s.inbox(chat, "外部执行结果待核对", err(e), { ref: op.id });
    });
    if (approval) work.waiting.get(approval.id)?.(false, err(e));
    throw e;
  }
  await work.afterAction(op);
  if (approval) work.waiting.get(approval.id)?.(true, result);
  return result;
}
