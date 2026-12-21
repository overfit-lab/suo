import type { Item, Message } from "../contracts/index.ts";
import {
  formatAgo,
  formatRunningFor,
  formatTime,
  resolveTimezone,
} from "./time.ts";

export function testedForAgent(tested: any) {
  if (!tested) return;
  return { ok: !!tested.ok, reason: tested.reason ?? "" };
}

export function skillSummaryForAgent(skill: Item) {
  return {
    id: skill.id,
    title: skill.title,
    description: skill.description,
    kindName: skill.kindName,
    version: skill.version,
    revision: skill.revision,
    status: skill.status,
    enabled: !!skill.enabled,
    executionGranted:
      !!skill.sharedToolsGrant && skill.sharedToolsGrant === skill.hash,
    tested: testedForAgent(skill.tested),
  };
}

export function skillForAgent(skill: Item) {
  return {
    ...skillSummaryForAgent(skill),
    ...(skill.program !== undefined ? { program: skill.program } : {}),
    ...(skill.test !== undefined ? { test: skill.test } : {}),
    ...(skill.check !== undefined ? { check: skill.check } : {}),
    ...(skill.examples?.length ? { examples: skill.examples } : {}),
  };
}

export function memoryForAgent(row: Record<string, any>) {
  return {
    id: row.id,
    address: row.address,
    key: row.key,
    scope: row.scope,
    status: row.status,
    revision: row.revision,
    ...(row.title !== undefined ? { title: row.title } : {}),
  };
}

export function messageForAgent(row: Message) {
  const { id, seq, created, role, source, text, meta } = row;
  return {
    id,
    seq,
    created,
    role,
    source: role === "user" ? source : undefined,
    text: meta.suppressed ? "[withdrawn]" : text,
    files: meta.suppressed ? undefined : (meta.files as string[] | undefined),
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
