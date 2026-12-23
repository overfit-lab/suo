import type { Item, Message } from "../contracts/index.ts";
import { activeVersion, currentVersion } from "../skills/definition.ts";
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
  const active = activeVersion(skill);
  const version = active ?? currentVersion(skill);
  return {
    id: skill.id,
    title: skill.title,
    description: skill.description,
    kindName: skill.kindName,
    status: active?.status ?? skill.status,
    enabled: !!skill.enabled,
    ...(skill.pendingVersion != null ? { pendingReview: true } : {}),
    tested: testedForAgent(version?.tested ?? skill.tested),
  };
}

export function skillForAgent(skill: Item) {
  const version = activeVersion(skill) ?? currentVersion(skill);
  return {
    ...skillSummaryForAgent(skill),
    ...(version?.program !== undefined ? { program: version.program } : {}),
    ...(version?.test !== undefined ? { test: version.test } : {}),
    ...(version?.check !== undefined ? { check: version.check } : {}),
    ...(version?.examples?.length ? { examples: version.examples } : {}),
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
