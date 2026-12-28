import { mainConversationId } from "../contracts/conversation.ts";
import { actionScope, allowed, sign } from "./norms.ts";
import { evaluatePolicy, isFullAccess } from "./engine.ts";
import { reviewShellCommand } from "./commandReview.ts";
import { expireApproval } from "./expire.ts";
import { waitForOwner } from "./native.ts";
import { enqueue } from "../events/index.ts";
import { finishAction } from "../events/index.ts";
import type { PolicyHost } from "./types.ts";
import { err } from "../shared/primitives.ts";
import { trustHostKey } from "../host/ssh.ts";
import { ensure, Problem, digest } from "../storage/index.ts";
import type { Item } from "../contracts/index.ts";
import type { RunContext } from "../contracts/run.ts";
import { effectTitles } from "./effects.ts";
import {
  approvalExpiresAt,
  approvalIsLive,
  type ApprovalScope,
} from "../contracts/approvals.ts";

import {
  buildIntent,
  normalizeActionPolicy,
  type ActionPolicy,
  type ActionGrant,
} from "./intent.ts";
export {
  normalizeActionPolicy,
  type ActionPolicy,
  type ActionGrant,
} from "./intent.ts";

function checkApproval(
  work: PolicyHost,
  conversationId: string,
  type: string,
  details: unknown,
) {
  ensure(
    work.tree.decide("approval", type, conversationId, { action: details })
      .approval === "ask",
    "Behavior tree denied this permission request",
    403,
  );
}

export function approval(
  this: PolicyHost,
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
    expires: approvalExpiresAt(
      type,
      details,
      this.s.prefs().approvalTimeoutMinutes,
    ),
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

export async function checkAction(
  this: PolicyHost,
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
  if (policy.read && effect === "credentials" && !isFullAccess(run))
    throw new Problem("Credentials are not accessible", 403);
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
    intent,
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
  const requiresApproval = () =>
    this.tree
      .evaluate("before_action", name, run.conversationId ?? "", { action })
      .some((check) => check.result.plan.some((step) => step.type === "ask"));
  const required = requiresApproval();
  const project =
    typeof scope.projectId === "string"
      ? this.s.get(scope.projectId)
      : undefined;
  const trusted = run.authority !== "other";
  const forceAsk =
    required ||
    scope.program === "ask" ||
    (intent.confirm && run.mode !== "full");
  const decision = evaluatePolicy(
    this.s,
    run,
    intent,
    (targetEffect) =>
      !!(
        scope.inScope &&
        project &&
        !forceAsk &&
        (allowed(this.s, project, targetEffect, run.conversationId) ||
          allowed(this.s, project, targetEffect))
      ),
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
    if (!externalAllowed)
      checkApproval(this, run.conversationId ?? mainConversationId, "mcp", action);
    return {
      effect,
      workspace,
      external: externalAllowed,
      scope,
    };
  }

  if (decision.verdict === "ask" || forceAsk) {
    let reviewReason: string | undefined;
    const canPreReview =
      shell &&
      !required &&
      scope.program !== "ask" &&
      this.s.prefs()["agent.utilityReview"] === "on";
    if (canPreReview) {
      const review = await reviewShellCommand(this, run, intent, effect, signal);
      signal.throwIfAborted();
      if (review?.verdict === "allow") {
        if (policy.approval)
          checkApproval(
            this,
            run.conversationId ?? mainConversationId,
            "native",
            action,
          );
        return { effect, workspace, scope };
      }
      reviewReason = review?.reason;
    }
    const verify = () => {
      signal.throwIfAborted();
      const after = buildIntent(run, name, details, policy).intent;
      const current = actionScope(
        this.s,
        { ...details, name },
        after,
        run.authority,
      );
      const verified = evaluatePolicy(this.s, run, after);
      if (verified.verdict === "deny") throw new Problem(verified.message, 403);
      ensure(
        digest(after) === digest(intent) &&
          current.authority === scope.authority &&
          current.binding === scope.binding &&
          current.projectId === scope.projectId,
        "Project authorization updated; confirm again",
        409,
      );
      return !requiresApproval() && !!current.persistent;
    };
    const persistent = !!scope.persistent && !required;
    const canPersist = () => {
      try {
        if (workspace) this.workspaces.verify(workspace);
        return verify();
      } catch {
        return false;
      }
    };
    const row = await waitForOwner(
      this,
      run,
      decision.verdict === "ask"
        ? decision.title
        : intent.approval || `请求${effectTitles[effect]}`,
      {
        ...action,
        persistent,
        ...(reviewReason ? { reviewReason } : {}),
      },
      signal,
      persistent ? canPersist : undefined,
    );
    signal.throwIfAborted();
    if (row.status === "expired") throw new Problem("Approval expired", 408);
    ensure(row.status === "approved", "Operation was not authorized", 403);
    verify();
  }
  if (policy.approval)
    checkApproval(this, run.conversationId ?? mainConversationId, "native", action);
  return { effect, workspace, scope };
}

export function requestMcp(
  this: PolicyHost,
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
    const timer =
      a.expires === null
        ? undefined
        : setTimeout(
            () => {
              cleanup();
              expireApproval(this.s, a);
              reject(new Problem("Approval expired", 408));
            },
            Math.max(0, a.expires - Date.now()),
          );
    timer?.unref();
    this.waiting.set(a.id, (allowed, result) => {
      cleanup();
      if (allowed && result !== undefined) resolve(JSON.parse(String(result)));
      else
        reject(new Problem(result || "Connected tool was not approved", 403));
    });
    if (cell.aborted) cancel();
    else cell.addEventListener("abort", cancel, { once: true });
  });
}

export async function decide(
  this: PolicyHost,
  id: string,
  allow: boolean,
  hash: string,
  revision: number,
  { scope = "once" }: { scope?: ApprovalScope } = {},
) {
  const a = this.s.need(id, "approval");
  ensure(
    a.status === "pending" &&
      approvalIsLive(a.expires) &&
      a.revision === revision &&
      a.hash === hash &&
      digest(a.details) === hash,
    "Approval expired or its content changed",
    409,
  );
  const d = a.details as Record<string, unknown>;
  const related: string[] = [];
  if (allow) checkApproval(this, a.conversationId, a.type, d);
  const operation = this.s.tx(() => {
    if (
      allow &&
      d.projectId &&
      d.binding &&
      (scope !== "once" || a.type === "mcp")
    )
      ensure(
        this.s.get(String(d.projectId))?.binding === d.binding,
        "Project authorization changed",
        409,
      );
    if (allow && scope !== "once") {
      ensure(
        d.persistent,
        "Choose a one-time approval for this operation",
        403,
      );
      ensure(
        this.waiting.get(id)?.canPersist?.(),
        "Project authorization updated; confirm again",
        409,
      );
      sign(this.s, a, scope);
      for (const row of this.s.byStatus("approval", "pending")) {
        if (
          row.id === id ||
          row.type !== "native" ||
          !row.details.persistent ||
          (scope === "session" && row.conversationId !== a.conversationId) ||
          row.details.projectId !== d.projectId ||
          row.details.binding !== d.binding ||
          row.details.effect !== d.effect ||
          !approvalIsLive(row.expires) ||
          digest(row.details) !== row.hash ||
          !this.waiting.get(row.id)?.canPersist?.()
        )
          continue;
        checkApproval(this, row.conversationId, row.type, row.details);
        this.s.patch(row.id, { status: "approved" }, row.revision);
        related.push(row.id);
      }
    }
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
    for (const sibling of related) this.waiting.get(sibling)?.(true);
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
  work: PolicyHost,
  op: Item,
  details: Record<string, unknown> & {
    name?: string;
    connector?: string;
    args?: unknown;
    hash?: string;
  },
  approval?: Item,
) {
  const name = String(details.name ?? "");
  const connector = String(details.connector ?? "");
  const args = details.args;
  const hash = String(details.hash ?? "");
  let result: string;
  try {
    if (approval)
      work.tree.evaluate("before_action", name, op.conversationId, {
        action: details,
      });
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
    work.s.tx(() =>
      finishAction(work.s, op, "needs_review", { error: err(error) }),
    );
    if (approval) work.waiting.get(approval.id)?.(false, err(error));
    throw error;
  }
  await work.afterAction(op);
  if (approval) work.waiting.get(approval.id)?.(true, result);
  return result;
}
