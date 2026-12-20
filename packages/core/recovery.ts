import { capabilities } from "../runtimes/capabilities.ts";
import { expireApproval } from "../permissions/expire.ts";
import { pruneSessions } from "../runtimes/session.ts";
import type { Life } from "./life.ts";
import type { Store } from "../storage/index.ts";
import type { Item } from "../contracts/index.ts";

// Only restart an isolated worker after a committed checkpoint. An unknown
// effect, including a still-running tool, always needs an owner's decision.
function resumable(s: Store, task: Item) {
  if (
    task.relation !== "worker" ||
    task.submission ||
    task.question ||
    !task.checkpoint?.next ||
    task.checkpoint.runId !== task.runId
  )
    return false;
  const attempt = s.get(task.runId);
  if (
    attempt?.kind !== "attempt" ||
    !capabilities(attempt.backend).audited ||
    attempt.taskId !== task.id ||
    attempt.status !== "running"
  )
    return false;
  const runs = new Set([
    task.runId,
    ...s
      .all("run", task.targetChat)
      .filter((run) => run.parentRun === task.runId)
      .map((run) => run.id),
  ]);
  if (
    s.need(task.chat, "chat").archived ||
    s
      .byStatus("approval", "pending", task.chat)
      .some((a) => runs.has(a.details?.runId))
  )
    return false;

  const ops = s.all("operation", task.chat).filter((op) => runs.has(op.runId));
  return (
    ops.some((op) => op.title === "progress_report") &&
    ops.every(
      (op) =>
        op.status === "completed" &&
        (op.title === "progress_report" || op.readOnly === true),
    ) &&
    !s.all("execution", task.chat).some((e) => e.eventId === task.runId)
  );
}
export function recover(this: Life) {
  const s = this.s;
  pruneSessions(s);
  s.tx(() => {
    for (const row of s.byStatus("check", "running"))
      s.patch(row.id, { status: "interrupted", outcome: "上次检查中断" });
    for (const msg of s.queue("steering"))
      s.updateMessage(msg.id, "queued", { steerRun: null });
    for (const msg of s.queue("running")) {
      s.updateMessage(msg.id, "interrupted");
      s.add(msg.chat, "system", "上次运行中断，请核对已执行的操作后重试。", {
        replyTo: msg.id,
        error: true,
      });
    }
    for (const task of s.all("task").filter((row) => row.temporaryWorkspace)) {
      s.patch(task.id, {
        temporaryWorkspace: null,
        status: "needs_review",
        error: "临时目录授权已过期，请重新交办任务",
      });
      s.inbox(task.chat, "临时目录授权已过期", task.title, { task: task.id });
    }
    for (const task of s.byStatus("task", "running"))
      if (resumable(s, task)) {
        s.patch(task.runId, { status: "interrupted" });
        s.patch(task.id, { status: "queued", progress: task.checkpoint.next });
      }
    for (const row of s.byStatus("decision", "running")) {
      s.patch(row.id, {
        status: "needs_review",
        trace: row.trace?.map((node: { status: string }) =>
          node.status === "running" ? { ...node, status: "cancelled" } : node,
        ),
      });
      if (
        !row.facts.event.messageId &&
        !row.ruleIds.length &&
        row.title !== "task.dispatched"
      )
        s.inbox(
          row.chat,
          "上次处理已中断，请核对",
          row.facts.event.title || "自动化",
          { ref: row.id },
        );
    }
    for (const kind of ["run", "task", "operation", "execution", "attempt"])
      for (const item of s.byStatus(kind, "running")) {
        s.patch(item.id, { status: "needs_review" });
        if (kind !== "attempt")
          s.inbox(item.chat, "运行中断，请核对", item.title, { ref: item.id });
      }
    for (const a of s.byStatus("approval", "pending"))
      if (a.type === "native" || a.details?.source === "code_mode") {
        expireApproval(s, a);
      }
  });
}
