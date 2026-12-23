import type { Item } from "../contracts/index.ts";
import type { Store } from "../storage/index.ts";
import { returnResult } from "../tasks/triggers.ts";
import { enqueue } from "./index.ts";
import { isTerminalTaskStatus } from "../contracts/tasks.ts";
import {
  taskChatMessage,
  taskNotice,
  taskReport,
  taskNotification,
} from "../tasks/reports.ts";

export function finishAction(
  s: Store,
  operation: Item,
  status: string,
  fields: Record<string, unknown> = {},
) {
  return s.tx(() => {
    const result = s.patch(operation.id, { ...fields, status });
    if (operation.publish)
      enqueue(s, operation.conversationId, {
        kind: `action.${status}`,
        id: operation.id,
        source: "tool",
        action: { name: operation.title, status },
        correlationId: operation.runId,
      });
    return result;
  });
}

export function finishTask(
  s: Store,
  id: string,
  status: string,
  fields: Record<string, unknown> = {},
) {
  return s.tx(() => {
    const task = s.patch(id, { ...fields, status });
    if (task.runId) {
      const run = s.get(String(task.runId));
      if (run?.status === "running")
        s.patch(run.id, {
          status,
          result: task.result,
          error: task.error,
          artifacts: task.artifacts,
        });
    }
    if (task.attemptId) {
      const attempt = s.get(String(task.attemptId));
      if (attempt?.status === "running")
        s.patch(attempt.id, {
          status,
          result: task.result,
          error: task.error,
          artifacts: task.artifacts,
          question: task.question,
        });
    }
    if (
      task.target === "new" &&
      task.runId &&
      task.result &&
      status === "completed"
    ) {
      s.add(
        task.conversationId,
        "assistant",
        task.result,
        { taskId: id, runId: task.runId, files: task.artifacts },
        task.backend,
      );
      if (taskNotification(task) !== "none")
        returnResult(
          s,
          task.origin.conversationId,
          task.conversationId,
          task.runId,
          task.title,
          task.result,
          task.origin.historyRevision,
        );
      return task;
    }
    const notify = taskNotification(task);
    if (notify === "none") return task;
    const report = taskReport(s, task);
    if (
      task.notify === "on_all_done" &&
      isTerminalTaskStatus(status) &&
      !report
    )
      return task;
    enqueue(s, task.conversationId, {
      kind: `task.${status}`,
      id: task.attemptId || `${id}_${task.revision}`,
      source: "task",
      taskId: id,
      taskReport: report,
      notice: taskNotice(s, task),
      chatMessage: taskChatMessage(task),
      files: task.artifacts,
      title: task.title,
      correlationId: id,
    });
    return task;
  });
}
