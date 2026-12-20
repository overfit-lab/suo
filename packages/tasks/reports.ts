import type { Item } from "../contracts/index.ts";
import type { Store } from "../storage/index.ts";
import { canQueueWake } from "../core/budget.ts";
import { z } from "zod";

export const reportSchema = z.array(
  z.object({ id: z.string(), attempt: z.number(), status: z.string() }),
);
type TaskReport = z.infer<typeof reportSchema>;

export function taskReport(store: Store, task: Item): TaskReport | undefined {
  if (!["on_done", "on_all_done"].includes(task.notify)) return;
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
          other.topic === task.topic &&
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
      task.status !== ref.status
    )
      return [];
    const { id, title, topic, status, question, result, error, artifacts } =
      task;
    return [
      {
        id,
        title,
        topic,
        status,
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
          topic: results[0].topic ?? null,
          separate: true,
        },
        "automation",
        "queued",
      ).id,
  );
}
