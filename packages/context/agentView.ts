import type { Item, MemoryItem, Message } from "../contracts/index.ts";
import { skillReadiness, skillView } from "../skills/definition.ts";
import {
  formatAgo,
  formatRunningFor,
  formatTime,
  resolveTimezone,
} from "./time.ts";

export function skillSummaryForAgent(skill: Item) {
  return skillView(skill);
}

export function skillForAgent(skill: Item) {
  const version = skillReadiness(skill).version;
  return {
    ...skillView(skill),
    ...(version?.program !== undefined ? { program: version.program } : {}),
    ...(version?.test !== undefined ? { test: version.test } : {}),
    ...(version?.check !== undefined ? { check: version.check } : {}),
    ...(version?.examples?.length ? { examples: version.examples } : {}),
  };
}

export type AgentMessage = {
  id: string;
  seq: number;
  created: number;
  role: Message["role"];
  source: string | undefined;
  text: string;
  files: string[] | undefined;
};

export function memoryForAgent(
  row: Pick<
    MemoryItem,
    "id" | "address" | "key" | "scope" | "status" | "revision"
  > & { content?: string; pendingContent?: string },
) {
  return {
    id: row.id,
    address: row.address,
    key: row.key,
    scope: row.scope,
    status: row.status,
    revision: row.revision,
    ...(row.content !== undefined ? { content: row.content } : {}),
    ...(row.pendingContent !== undefined
      ? { pendingContent: row.pendingContent }
      : {}),
  };
}

export function messageForAgent(row: Message): AgentMessage {
  const { id, seq, created, role, source, text, meta } = row;
  const files =
    !meta.suppressed && Array.isArray(meta.files)
      ? meta.files.filter((id: unknown): id is string => typeof id === "string")
      : undefined;
  return {
    id,
    seq,
    created,
    role,
    source: role === "user" ? source : undefined,
    text: meta.suppressed ? "[withdrawn]" : text,
    files,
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
    budget: task.budget,
    ...taskTimes(task, timezone, now),
  };
}
