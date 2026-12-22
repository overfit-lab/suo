import type { Item } from "../contracts/index.ts";
import type { Store } from "../storage/index.ts";
import { canQueueWake } from "../core/budget.ts";
import { z } from "zod";

export function generatedFiles(store: Store, task: Item, runId?: string) {
  return store
    .all("file", task.chat)
    .filter((file) =>
      runId
        ? file.runId === runId
        : file.runId && store.get(file.runId)?.parentRun === task.runId,
    )
    .map((file) => file.id);
}

export const reportSchema = z.array(
  z.object({ id: z.string(), attempt: z.number(), status: z.string() }),
);
type TaskReport = z.infer<typeof reportSchema>;

export function taskNotification(store: Store, task: Item) {
  if (task.parentTask) {
    const parent = store.get(task.parentTask);
    if (parent && ["queued", "running"].includes(parent.status)) return "none";
    return "on_done";
  }
  if (
    task.delegated &&
    task.source &&
    store.findMessage(task.source)?.status === "running"
  )
    return "none";
  return task.notify;
}

export function taskNotice(store: Store, task: Item) {
  if (!task.runId) return;
  const notify = taskNotification(store, task);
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
  ) {
    return {
      title: "Task paused · " + task.title,
      body: String(task.progress || task.error || task.title).slice(0, 500),
      task: task.id,
    };
  }
  if (task.status === "failed") {
    return {
      title: "Task incomplete · " + task.title,
      body: String(task.error || task.title).slice(0, 500),
      task: task.id,
    };
  }
}

export function taskChatMessage(store: Store, task: Item) {
  if (!task.runId || taskNotification(store, task) !== "note") return;
  if (!["completed", "waiting_input", "needs_review"].includes(task.status))
    return;
  const body = String(task.question || task.result || "").trim();
  return body ? `${task.title}\n${body}` : undefined;
}

export function taskReport(store: Store, task: Item): TaskReport | undefined {
  if (!["on_done", "on_all_done"].includes(taskNotification(store, task)))
    return;
  let items = [task];
  if (
    task.notify === "on_all_done" &&
    task.batchId &&
    task.status !== "waiting_input"
  ) {
    items = store
      .all("task", task.chat)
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

export function reportsFor(store: Store, chat: string, report: TaskReport) {
  return report.flatMap((ref) => {
    const task = store.get(ref.id);
    if (
      task?.kind !== "task" ||
      task.chat !== chat ||
      task.attempt !== ref.attempt ||
      task.reportedAttempt === ref.attempt ||
      task.status !== ref.status
    )
      return [];
    const { id, title, status, progress, checkpoint, question, result, error, artifacts } = task;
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
  chat: string,
  report: TaskReport,
  key: string,
  text: string,
  agent?: string,
  model?: string,
  effort?: string,
) {
  const results = reportsFor(store, chat, report);
  if (
    !results.length ||
    results.length !== report.length ||
    !canQueueWake(store)
  )
    return;
  const source = store.get(results[0].id)?.source;
  const parent = source && store.findMessage(source);
  const selection =
    parent?.chat === chat && parent.meta.projectId
      ? {
          projectId: parent.meta.projectId,
          projectBinding: parent.meta.projectBinding,
        }
      : {};
  store.once(
    key,
    { chat, report },
    () =>
      store.add(
        chat,
        "system",
        text,
        {
          taskReport: report,
          ...selection,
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
