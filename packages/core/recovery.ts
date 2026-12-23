import { expireApproval } from "../policy/expire.ts";
import { pruneSessions } from "../runtimes/session.ts";
import { isTerminalTaskStatus } from "../contracts/tasks.ts";
import { finalizeOwnerWorkspaces } from "../execution/runs.ts";
import type { Life } from "./life.ts";
import { recoverLearning } from "../learning/batches.ts";

const interruptedRunMessage =
  "The previous run was interrupted. Check executed operations and retry.";

export function recover(this: Life) {
  const s = this.s;
  pruneSessions(s);
  s.tx(() => {
    for (const row of s.byStatus("check", "running"))
      s.patch(row.id, {
        status: "interrupted",
        outcome: "Previous check interrupted",
      });
    recoverLearning(s);
    for (const message of s.queue("steering"))
      s.updateMessage(message.id, "queued", { steerRun: null });
    for (const message of s.queue("running")) {
      s.updateMessage(message.id, "interrupted");
      s.add(
        message.conversationId,
        "system",
        interruptedRunMessage,
        { replyTo: message.id, error: true },
      );
    }
    for (const row of s.byStatus("decision", "running")) {
      s.patch(row.id, {
        status: "needs_review",
        trace: row.trace?.map((node: { status: string }) =>
          node.status === "running"
            ? { ...node, status: "cancelled" }
            : node,
        ),
      });
    }
    for (const task of s.byStatus("task", "running")) {
      const sideEffects = s
        .all("operation", task.conversationId)
        .some(
          (operation) =>
            operation.taskId === task.id &&
            !operation.readOnly &&
            ["running", "completed", "waiting_approval"].includes(
              operation.status,
            ),
        );
      s.patch(task.id, {
        status: sideEffects ? "needs_review" : "queued",
        runId: null,
        attemptId: null,
        ...(sideEffects
          ? { error: "The previous run was interrupted; review and retry." }
          : { error: "" }),
      });
    }
    for (const run of s.all("run")) {
      if (run.role === "subagent") {
        if (!["queued", "running"].includes(run.status)) continue;
        s.patch(run.id, {
          status: "cancelled",
          closed: true,
          error: "Parent run ended",
        });
        const message = run.messageId
          ? s.findMessage(String(run.messageId))
          : undefined;
        if (message && ["pending", "queued", "running"].includes(message.status))
          s.updateMessage(message.id, "cancelled");
        continue;
      }
      if (run.status === "running") {
        s.patch(run.id, { status: "needs_review", error: interruptedRunMessage });
        continue;
      }
      if (run.status === "queued" && run.role === "primary") {
        s.patch(run.id, { status: "cancelled", closed: true, error: "Run interrupted" });
        if (run.messageId) {
          const message = s.findMessage(String(run.messageId));
          if (message && ["pending", "queued"].includes(message.status))
            s.updateMessage(message.id, "cancelled");
        }
      }
    }
    for (const kind of ["operation", "execution", "attempt"])
      for (const item of s.byStatus(kind, "running"))
        s.patch(item.id, { status: "needs_review" });
    for (const approval of s.byStatus("approval", "pending"))
      if (approval.type === "native") expireApproval(s, approval);
  });
  for (const row of s.all("workspace")) {
    if (
      row.kind !== "workspace" ||
      row.status !== "active" ||
      row.workspaceKind === "shared"
    )
      continue;
    if (row.ownerType === "task")
      finalizeOwnerWorkspaces(this, { type: "task", id: String(row.ownerId) });
    else if (row.ownerType === "run")
      finalizeOwnerWorkspaces(this, { type: "run", id: String(row.ownerId) });
  }
  for (const task of s.all("task"))
    if (isTerminalTaskStatus(String(task.status)))
      finalizeOwnerWorkspaces(this, { type: "task", id: task.id });
}
