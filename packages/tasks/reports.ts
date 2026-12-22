import type { Item } from "../contracts/index.ts";
import type { Store } from "../storage/index.ts";
import { z } from "zod";

export function generatedFiles(store: Store, task: Item, runId?: string) {
  return store
    .all("file", task.conversationId)
    .filter((file) =>
      runId
        ? file.runId === runId
        : file.runId &&
          store.get(String(file.runId))?.parentRunId === task.runId,
    )
    .map((file) => file.id);
}

export const reportSchema = z.array(
  z.object({ id: z.string(), attempt: z.number(), status: z.string() }),
);
export type TaskReport = z.infer<typeof reportSchema>;

export function taskNotification(task: Item) {
  if (task.parentTask) {
    return ["queued", "running"].includes(task.status) ? "none" : "on_done";
  }
  return task.notify ?? "on_done";
}

export function taskNotice(store: Store, task: Item) {
  if (!task.runId) return;
  const notify = taskNotification(task);
  if (!["on_done", "on_all_done"].includes(notify)) return;
  if (["completed", "waiting_input", "needs_review"].includes(task.status)) {
    const body = String(task.question || task.result || "").trim();
    if (!body) return;
    return { title: task.title, body: body.slice(0, 500), task: task.id };
  }
  if (
    ["budget_exhausted", "wall_time_exhausted", "cost_exhausted"].includes(
      task.status,
    )
  )
    return {
      title: "Task paused · " + task.title,
      body: String(task.progress || task.error || task.title).slice(0, 500),
      task: task.id,
    };
  if (task.status === "failed")
    return {
      title: "Task incomplete · " + task.title,
      body: String(task.error || task.title).slice(0, 500),
      task: task.id,
    };
}

export function taskChatMessage(task: Item) {
  if (!task.runId || taskNotification(task) !== "note") return;
  if (!["completed", "waiting_input", "needs_review"].includes(task.status))
    return;
  const body = String(task.question || task.result || "").trim();
  return body ? `${task.title}\n${body}` : undefined;
}

export function taskReport(store: Store, task: Item): TaskReport | undefined {
  const notify = taskNotification(task);
  if (!["on_done", "on_all_done"].includes(notify)) return;
  let items = [task];
  if (
    task.notify === "on_all_done" &&
    task.batchId &&
    task.status !== "waiting_input"
  ) {
    items = store
      .all("task", task.conversationId)
      .filter(
        (other) =>
          other.batchId === task.batchId &&
          other.notify === task.notify &&
          other.status !== "pending_dispatch",
      );
    if (
      items.some((other) =>
        ["queued", "running", "waiting_input"].includes(other.status),
      )
    )
      return;
  }
  if (!items.some((other) => other.runId && other.status !== "cancelled"))
    return;
  return items.map(({ id, attempt, status }) => ({ id, attempt, status }));
}

export function reportsFor(store: Store, conversationId: string, report: TaskReport) {
  return report.flatMap((ref) => {
    const task = store.get(ref.id);
    if (
      task?.kind !== "task" ||
      task.conversationId !== conversationId ||
      task.attempt !== ref.attempt ||
      task.reportedAttempt === ref.attempt ||
      task.status !== ref.status
    )
      return [];
    const {
      id,
      title,
      status,
      progress,
      checkpoint,
      question,
      result,
      error,
      artifacts,
    } = task;
    return [
      {
        id,
        title,
        status,
        progress: progress || undefined,
        next: checkpoint?.next || undefined,
        question,
        result: result?.slice(0, 8000),
        error,
        artifacts,
      },
    ];
  });
}

export function queueReport(
  store: Store,
  conversationId: string,
  report: TaskReport,
  key: string,
  text: string,
  agent?: string,
  model?: string,
  effort?: string,
) {
  const results = reportsFor(store, conversationId, report);
  if (!results.length || results.length !== report.length) return;
  if (store.queue().length > 0 && store.prefs().dailyBackground === "0") return;
  store.once(
    key,
    { conversationId, report },
    () =>
      store.add(
        conversationId,
        "system",
        text,
        {
          taskReport: report,
          agent,
          ...(model ? { model } : {}),
          ...(effort ? { effort } : {}),
          separate: true,
        },
        "automation",
        "queued",
      ).id,
  );
}
