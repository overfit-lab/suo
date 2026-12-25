import type { Item } from "../contracts/index.ts";
import {
  formatAgo,
  formatRunningFor,
  formatTime,
  resolveTimezone,
} from "../context/time.ts";

export function taskView(task: Item, timezone?: string, now = Date.now()) {
  const zone = resolveTimezone(timezone);
  const started = Number(task.startedAt ?? task.created);
  return {
    id: task.id,
    title: task.title,
    conversationId: task.lastConversationId ?? task.conversationId,
    trigger: task.trigger,
    target: task.target,
    goal: task.goal,
    status: task.status,
    progress: task.progress,
    checkpoint: task.checkpoint
      ? { completed: task.checkpoint.completed, next: task.checkpoint.next }
      : undefined,
    question: task.question,
    result: task.result,
    error: task.error,
    files: task.files,
    artifacts: task.artifacts,
    capability: task.capability,
    workspaceMode: task.workspaceMode,
    due: task.due,
    budget: task.budget,
    createdAt: formatTime(task.created, zone),
    updatedAt: formatTime(task.updated, zone),
    createdAgo: formatAgo(task.created, now),
    updatedAgo: formatAgo(task.updated, now),
    ...(task.status === "running"
      ? { runningFor: formatRunningFor(started, now) }
      : {}),
  };
}
