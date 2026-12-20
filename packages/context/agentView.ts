import type { Item, Message } from "../contracts/index.ts";
import {
  formatAgo,
  formatRunningFor,
  formatTime,
  resolveTimezone,
} from "./time.ts";

export function messageForAgent(row: Message) {
  const { id, seq, created, role, source, text, meta } = row;
  return {
    id,
    seq,
    created,
    role,
    source: role === "user" ? source : undefined,
    text: meta.suppressed ? "[已撤销]" : text,
    files: meta.suppressed ? undefined : (meta.files as string[] | undefined),
  };
}

export function topicForAgent(topic: Item) {
  const { id, title, revision, checkpoint, decisions } = topic;
  return {
    id,
    title,
    revision,
    checkpoint,
    decisions: decisions?.map(({ text }: { text: string }) => text),
  };
}

export type AgentCheckpoint = { completed: string; next?: string };

export function checkpointForAgent(checkpoint?: AgentCheckpoint) {
  if (!checkpoint) return;
  const { completed, next } = checkpoint;
  return { completed, next };
}

export function taskTimes(
  task: Item,
  timezone?: string,
  now = Date.now(),
  started = task.created,
) {
  const zone = resolveTimezone(timezone);
  return {
    createdAt: formatTime(task.created, zone),
    updatedAt: formatTime(task.updated, zone),
    createdAgo: formatAgo(task.created, now),
    updatedAgo: formatAgo(task.updated, now),
    ...(task.status === "running"
      ? { runningFor: formatRunningFor(started, now) }
      : {}),
  };
}

export function taskForAgent(task: Item, timezone?: string, now = Date.now()) {
  return {
    id: task.id,
    title: task.title,
    goal: task.goal,
    status: task.status,
    progress: task.progress,
    checkpoint: checkpointForAgent(task.checkpoint),
    question: task.question,
    result: task.result,
    error: task.error,
    files: task.files,
    artifacts: task.artifacts,
    access: task.access,
    due: task.due,
    topic: task.topic,
    projectId: task.projectId,
    targetChat: task.targetChat,
    parentTask: task.parentTask,
    workspace: task.workspace,
    budget: task.budget,
    spent: task.spent,
    relation: task.relation,
    notify: task.notify,
    ...taskTimes(task, timezone, now),
  };
}
