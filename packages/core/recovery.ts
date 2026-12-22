import { expireApproval } from "../policy/expire.ts";
import { pruneSessions } from "../runtimes/session.ts";
import type { Life } from "./life.ts";

export function recover(this: Life) {
  const s = this.s;
  pruneSessions(s);
  s.tx(() => {
    for (const row of s.byStatus("check", "running"))
      s.patch(row.id, {
        status: "interrupted",
        outcome: "Previous check interrupted",
      });
    for (const row of s.byStatus("learningReport", "running"))
      s.patch(row.id, {
        status: "interrupted",
        summary: "Previous learning interrupted",
      });
    for (const message of s.queue("steering"))
      s.updateMessage(message.id, "queued", { steerRun: null });
    for (const message of s.queue("running")) {
      s.updateMessage(message.id, "interrupted");
      s.add(
        message.conversationId,
        "system",
        "The previous run was interrupted. Check executed operations and retry.",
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
    for (const kind of ["run", "operation", "execution", "attempt"])
      for (const item of s.byStatus(kind, "running"))
        s.patch(item.id, { status: "needs_review" });
    for (const approval of s.byStatus("approval", "pending"))
      if (approval.type === "native") expireApproval(s, approval);
  });
}
