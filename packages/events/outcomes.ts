import type { Item } from "../contracts/index.ts";
import type { Store } from "../storage/index.ts";
import { enqueue } from "./index.ts";
import {
  taskChatMessage,
  taskNotice,
  taskReport,
} from "../tasks/reports.ts";

export function finishAction(
  s: Store,
  op: Item,
  status: string,
  fields: Record<string, unknown> = {},
) {
  return s.tx(() => {
    const result = s.patch(op.id, { ...fields, status });
    if (op.publish)
      enqueue(s, op.chat, {
        kind: `action.${status}`,
        id: op.id,
        source: "tool",
        action: { name: op.title, status },
        correlationId: op.runId,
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
    const task = s.patch(id, { ...fields, status, temporaryWorkspace: null });
    const attempt = task.runId && s.get(task.runId);
    if (attempt?.status === "running")
      s.patch(attempt.id, {
        status,
        result: task.result,
        error: task.error,
        artifacts: task.artifacts,
      });
    enqueue(s, task.chat, {
      kind: `task.${status}`,
      id: task.runId || `${id}_${task.revision}`,
      source: "task",
      taskId: id,
      taskReport: taskReport(s, task),
      notice: taskNotice(s, task),
      chatMessage: taskChatMessage(s, task),
      files: task.artifacts,
      title: task.title,
      correlationId: id,
    });
    return task;
  });
}
