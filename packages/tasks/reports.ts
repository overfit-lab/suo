import type { Item } from "../contracts/index.ts";
import type { Store } from "../storage/index.ts";
import { z } from "zod";
import { quotaLimit } from "../core/budget.ts";
import {
  isActiveTaskStatus,
  isAttentionTaskStatus,
  isLimitTaskStatus,
} from "../contracts/tasks.ts";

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

const reportEntrySchema = z.object({
  id: z.string(),
  attempt: z.number(),
  status: z.string(),
  conversationId: z.string().optional(),
  title: z.string().optional(),
  progress: z.string().optional(),
  next: z.string().optional(),
  question: z.string().nullable().optional(),
  result: z.string().nullable().optional(),
  error: z.string().nullable().optional(),
  artifacts: z.array(z.string()).optional(),
});
export const reportSchema = z.array(reportEntrySchema);
export type TaskReportEntry = z.infer<typeof reportEntrySchema>;
export type TaskReport = TaskReportEntry[];

export function taskNotification(task: Item) {
  return task.notify ?? "on_done";
}

export function taskNotice(store: Store, task: Item) {
  if (!task.runId) return;
  const notify = taskNotification(task);
  if (!["on_done", "on_all_done"].includes(notify)) return;
  if (isAttentionTaskStatus(task.status)) {
    const body = String(task.question || task.result || "").trim();
    if (!body) return;
    return { title: task.title, body: body.slice(0, 500), task: task.id };
  }
  if (isLimitTaskStatus(task.status))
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
  if (!isAttentionTaskStatus(task.status)) return;
  const body = String(task.question || task.result || "").trim();
  return body ? `${task.title}\n${body}` : undefined;
}

function snapshot(task: Item): TaskReportEntry {
  return {
    id: task.id,
    attempt: task.attempt ?? 0,
    status: task.status,
    conversationId: task.conversationId,
    title: task.title,
    ...(task.progress ? { progress: task.progress } : {}),
    ...(task.checkpoint?.next ? { next: task.checkpoint.next } : {}),
    question: task.question ?? null,
    result: task.result?.slice(0, 8000) ?? null,
    error: task.error ?? null,
    artifacts: task.artifacts ?? [],
  };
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
      items.some(
        (other) =>
          isActiveTaskStatus(other.status) ||
          other.status === "waiting_input",
      )
    )
      return;
  }
  if (!items.some((other) => other.runId && other.status !== "cancelled"))
    return;
  return items.map(snapshot);
}

function currentTaskForRef(
  store: Store,
  conversationId: string,
  ref: TaskReportEntry,
) {
  const task = store.get(ref.id);
  if (task?.kind !== "task" || task.conversationId !== conversationId)
    return;
  if (task.attempt !== ref.attempt || task.status !== ref.status) return;
  if (task.reportedAttempt === ref.attempt) return;
  return task;
}

function reportRow(entry: TaskReportEntry) {
  return {
    id: entry.id,
    title: entry.title ?? "",
    status: entry.status,
    progress: entry.progress || undefined,
    next: entry.next || undefined,
    question: entry.question ?? undefined,
    result: entry.result?.slice(0, 8000) ?? "",
    error: entry.error ?? undefined,
    artifacts: entry.artifacts,
  };
}

export function reportsFor(
  store: Store,
  conversationId: string,
  report: TaskReport,
) {
  return report.flatMap((entry) => {
    if (entry.title !== undefined) {
      const task = store.get(entry.id);
      if ((entry.conversationId ?? task?.conversationId) !== conversationId)
        return [];
      return [reportRow(entry)];
    }
    const task = currentTaskForRef(store, conversationId, entry);
    return task ? [reportRow(snapshot(task))] : [];
  });
}

/** Filter report refs to tasks still at the same attempt and status. */
export function deliverableReport(
  store: Store,
  conversationId: string,
  report: TaskReport,
) {
  return report.flatMap((ref) => {
    const task = currentTaskForRef(store, conversationId, ref);
    return task ? [snapshot(task)] : [];
  });
}

/** Claim valid report entries once when their message starts, persisting dedupe. */
export function claimTaskReport(
  store: Store,
  conversationId: string,
  report: TaskReport,
) {
  const entries = deliverableReport(store, conversationId, report);
  if (!entries.length) return;
  store.tx(() => {
    for (const entry of entries)
      store.patch(entry.id, { reportedAttempt: entry.attempt });
  });
  return entries;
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
  const results = deliverableReport(store, conversationId, report);
  if (!results.length) return;
  if (store.queue().length > 0 && quotaLimit(store.prefs(), "dailyBackground") === 0)
    return;
  store.once(
    key,
    {
      conversationId,
      report: results.map(({ id, attempt, status }) => ({
        id,
        attempt,
        status,
      })),
    },
    () =>
      store.add(
        conversationId,
        "system",
        text,
        {
          taskReport: results,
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
