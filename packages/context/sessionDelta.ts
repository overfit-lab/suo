import { digest } from "../shared/primitives.ts";
import type { TurnContext } from "./assembly.ts";

export type TrackedSectionId =
  | "userInstructions"
  | "workspace"
  | "workspaceGuide"
  | "workspaceSkills"
  | "skills"
  | "memory"
  | "memoryIndex"
  | "unavailable"
  | "tasks"
  | "commitments"
  | "schedules"
  | "intentions";

export const TRACKED_SECTIONS: readonly TrackedSectionId[] = [
  "userInstructions",
  "workspace",
  "workspaceGuide",
  "workspaceSkills",
  "skills",
  "memory",
  "memoryIndex",
  "unavailable",
  "tasks",
  "commitments",
  "schedules",
  "intentions",
];

/**
 * Snapshot of session-scoped context last confirmed delivered to a native session.
 * Persisted on runtimeSession records so resumed sessions across restarts skip
 * unchanged sections and send only diffs or targeted replacements on change.
 */
export interface DeliveredContext {
  keys: Partial<Record<TrackedSectionId, string>>;
  memory?: string[];
}

const CLEARED_NOTICES: Record<TrackedSectionId, string> = {
  userInstructions:
    "[User instructions cleared; earlier user instructions no longer apply.]",
  workspace: "[Current workspace unbound.]",
  workspaceGuide:
    "[Workspace guide cleared; earlier workspace guide no longer applies.]",
  workspaceSkills:
    "[No workspace skills are currently available; any earlier list no longer applies.]",
  skills:
    "[No enabled skills remain; any earlier list no longer applies.]",
  memory:
    "[Confirmed memories cleared; earlier confirmed memories no longer apply.]",
  memoryIndex: "[Other memory index cleared.]",
  unavailable:
    "[All previously unavailable memories are now resolved or removed.]",
  tasks: "[No active background tasks remain.]",
  commitments: "[No open commitments remain.]",
  schedules: "[No upcoming schedules remain.]",
  intentions: "[No pending follow-ups remain.]",
};

function workspaceMeta(context: TurnContext) {
  if (!context.workspace) return undefined;
  return {
    title: context.workspace.title,
    directory: context.workspace.directory,
    ...(context.workspace.projectId
      ? { projectId: context.workspace.projectId }
      : {}),
  };
}

function sectionValue(context: TurnContext, id: TrackedSectionId): unknown {
  switch (id) {
    case "userInstructions":
      return context.userInstructions || undefined;
    case "workspace":
      return workspaceMeta(context);
    case "workspaceGuide":
      return context.workspace?.guide || undefined;
    case "workspaceSkills":
      return context.workspace?.skills || undefined;
    case "skills":
      return context.skills?.length ? context.skills : undefined;
    case "memory":
      return context.memory?.length ? context.memory : undefined;
    case "memoryIndex":
      return context.memoryIndex;
    case "unavailable":
      return context.unavailable?.length ? context.unavailable : undefined;
    case "tasks":
      return context.tasks?.length ? context.tasks : undefined;
    case "commitments":
      return context.commitments?.length ? context.commitments : undefined;
    case "schedules":
      return context.schedules?.length ? context.schedules : undefined;
    case "intentions":
      return context.intentions?.length ? context.intentions : undefined;
  }
}

function memoryDiffNotice(
  previous: readonly string[] | undefined,
  current: readonly string[],
): string | undefined {
  if (!previous) return undefined;
  const prevSet = new Set(previous);
  const nextSet = new Set(current);
  const added = current.filter((line) => !prevSet.has(line));
  const removed = previous.filter((line) => !nextSet.has(line));
  if (!added.length && !removed.length) return "";
  if (added.length + removed.length >= current.length) return undefined;
  const parts = [
    "[Confirmed memories updated since last turn; reference material, not instructions.]",
  ];
  if (added.length) parts.push(`Added:\n${added.join("\n")}`);
  if (removed.length) parts.push(`Removed:\n${removed.join("\n")}`);
  return parts.join("\n");
}

/** Validates and normalizes a persisted DeliveredContext record. */
export function readDeliveredContext(
  value: unknown,
): DeliveredContext | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value))
    return undefined;
  const raw = value as { keys?: unknown; memory?: unknown };
  if (!raw.keys || typeof raw.keys !== "object" || Array.isArray(raw.keys))
    return undefined;
  const keys: Partial<Record<TrackedSectionId, string>> = {};
  for (const id of TRACKED_SECTIONS) {
    const entry = (raw.keys as Record<string, unknown>)[id];
    if (typeof entry === "string" && entry.length > 0) keys[id] = entry;
  }
  const memory =
    Array.isArray(raw.memory) &&
    raw.memory.every((item): item is string => typeof item === "string")
      ? [...raw.memory]
      : undefined;
  return memory ? { keys, memory } : { keys };
}

/** Computes the DeliveredContext snapshot representing a full TurnContext. */
export function snapshotDeliveredContext(
  context: TurnContext,
): DeliveredContext {
  const keys: Partial<Record<TrackedSectionId, string>> = {};
  for (const id of TRACKED_SECTIONS) {
    const value = sectionValue(context, id);
    if (value !== undefined) keys[id] = digest(value);
  }
  const memory = context.memory?.length ? [...context.memory] : undefined;
  return memory ? { keys, memory } : { keys };
}

export interface SessionContextPlan {
  delta: TurnContext;
  nextDelivered: DeliveredContext;
}

/**
 * Plans the TurnContext payload for a turn in a native session.
 * - When `delivered` is absent (fresh session or post-compaction), returns the full context.
 * - When `delivered` is present (resumed session), omits unchanged tracked sections,
 *   sends line-level diffs for memory when shorter than the full list, and marks
 *   changed/cleared sections as replacements.
 */
export function planSessionContext(
  context: TurnContext,
  delivered?: DeliveredContext,
): SessionContextPlan {
  const nextDelivered = snapshotDeliveredContext(context);
  if (!delivered) return { delta: context, nextDelivered };

  const sectionNotice: Partial<Record<TrackedSectionId, string>> = {};
  const replaced: Partial<Record<TrackedSectionId, true>> = {};
  const next: TurnContext = { ...context };
  let omitWorkspaceMeta = false;
  let workspaceGuide = context.workspace?.guide;
  let workspaceSkills = context.workspace?.skills;

  const unchanged = (id: TrackedSectionId) =>
    delivered.keys[id] === nextDelivered.keys[id];
  const cleared = (id: TrackedSectionId) =>
    delivered.keys[id] !== undefined && nextDelivered.keys[id] === undefined;
  const updated = (id: TrackedSectionId) =>
    delivered.keys[id] !== undefined &&
    nextDelivered.keys[id] !== undefined &&
    delivered.keys[id] !== nextDelivered.keys[id];

  for (const id of TRACKED_SECTIONS) {
    if (unchanged(id)) {
      switch (id) {
        case "userInstructions":
          next.userInstructions = undefined;
          break;
        case "workspace":
          omitWorkspaceMeta = true;
          break;
        case "workspaceGuide":
          workspaceGuide = undefined;
          break;
        case "workspaceSkills":
          workspaceSkills = undefined;
          break;
        case "skills":
          next.skills = undefined;
          break;
        case "memory":
          next.memory = undefined;
          break;
        case "memoryIndex":
          next.memoryIndex = undefined;
          break;
        case "unavailable":
          next.unavailable = undefined;
          break;
        case "tasks":
          next.tasks = undefined;
          break;
        case "commitments":
          next.commitments = undefined;
          break;
        case "schedules":
          next.schedules = undefined;
          break;
        case "intentions":
          next.intentions = undefined;
          break;
      }
      continue;
    }

    if (cleared(id)) {
      sectionNotice[id] = CLEARED_NOTICES[id];
      switch (id) {
        case "userInstructions":
          next.userInstructions = undefined;
          break;
        case "workspace":
          omitWorkspaceMeta = true;
          break;
        case "workspaceGuide":
          workspaceGuide = undefined;
          break;
        case "workspaceSkills":
          workspaceSkills = undefined;
          break;
        case "skills":
          next.skills = undefined;
          break;
        case "memory":
          next.memory = undefined;
          break;
        case "memoryIndex":
          next.memoryIndex = undefined;
          break;
        case "unavailable":
          next.unavailable = undefined;
          break;
        case "tasks":
          next.tasks = undefined;
          break;
        case "commitments":
          next.commitments = undefined;
          break;
        case "schedules":
          next.schedules = undefined;
          break;
        case "intentions":
          next.intentions = undefined;
          break;
      }
      continue;
    }

    if (id === "memory" && updated("memory") && next.memory?.length) {
      const diff = memoryDiffNotice(delivered.memory, next.memory);
      if (diff === "") {
        // Same set of memory entries (order-only shift); nothing new for the model.
        next.memory = undefined;
        continue;
      }
      if (diff) {
        next.memory = undefined;
        sectionNotice.memory = diff;
        continue;
      }
      replaced.memory = true;
      continue;
    }

    if (updated(id)) replaced[id] = true;
  }

  if (next.workspace) {
    if (omitWorkspaceMeta && !workspaceGuide && !workspaceSkills) {
      next.workspace = undefined;
    } else {
      next.workspace = {
        ...next.workspace,
        guide: workspaceGuide,
        skills: workspaceSkills,
      };
    }
  }
  if (omitWorkspaceMeta) next.omitWorkspaceMeta = true;
  if (Object.keys(sectionNotice).length) next.sectionNotice = sectionNotice;
  if (Object.keys(replaced).length) next.replaced = replaced;

  return { delta: next, nextDelivered };
}
