import { mainConversationId } from "../contracts/conversation.ts";
import { snapshotList } from "../workspaces/snapshots.ts";
import { visibleNorms } from "../policy/norms.ts";
import { timeline } from "../scheduler/timeline.ts";
import { inboxCounts } from "./inbox.ts";
import { sanitize } from "../conversations/index.ts";
import type {
  AutomationSnapshot,
  CalendarSnapshot,
  LibrarySnapshot,
  ShellSnapshot,
  Snapshot,
  WebSettingsSnapshot,
  WorkSnapshot,
} from "../contracts/index.ts";
import type { Suo } from "./index.ts";

export function shellSnapshot(core: Suo): ShellSnapshot {
  const s = core.s;
  const conversations = s
    .all("conversation")
    .map(sanitize)
    .sort(
      (left, right) =>
        Number(right.id === mainConversationId) -
          Number(left.id === mainConversationId) ||
        Number(!!right.pinned) - Number(!!left.pinned) ||
        (right.activity || right.created) - (left.activity || left.created),
    );
  const checks = new Map<string, (typeof conversations)[number]>();
  for (const row of s.all("check", undefined, 300))
    if (!checks.has(row.binding)) checks.set(row.binding, row);
  const activeTaskCount = s.countActiveTasks();
  const waitingTasks = s
    .all("task")
    .filter((task) => task.status === "waiting_input")
    .map((task) => ({
      id: task.id,
      conversationId: String(task.conversationId || mainConversationId),
      title: String(task.title ?? ""),
      question: task.question ? String(task.question) : undefined,
      updated: Number(task.updated ?? task.created ?? 0),
    }));
  const pendingMemories = core.memory
    .owner(undefined, false)
    .filter(
      (row) => row.status === "proposed" || row.pendingContent !== undefined,
    )
    .slice(0, 30)
    .map((row) => ({
      id: row.id,
      conversationId: row.conversationId || mainConversationId,
      key: row.key,
      name: row.name,
      content: row.content,
      pendingContent: row.pendingContent,
      revision: row.revision,
      updated: row.updated,
    }));
  return {
    conversations,
    inbox: inboxCounts(s),
    approvals: s.byStatus("approval", "pending"),
    waitingTasks,
    pendingMemories,
    projects: s.all("project").map((project) => ({
      ...project,
      latestCheck: project.binding ? checks.get(project.binding) : undefined,
    })),
    preferences: s.prefs(),
    backends: core.runtime.installed(),
    workerBackends: core.runtime.workerBackends(),
    providerNames: Object.fromEntries(
      core.runtime.catalog
        .getProviders()
        .map((provider) => [provider.id, provider.name]),
    ),
    keys: core.runtime.configured(),
    activeTaskCount,
    cursor: s.cursor(),
  };
}

export function workSnapshot(core: Suo): WorkSnapshot {
  const s = core.s;
  return {
    tasks: s.all("task"),
    attempts: s.all("attempt", undefined, 80),
    commitments: s.all("commitment"),
    intentions: s.all("intention"),
  };
}

export function calendarSnapshot(core: Suo): CalendarSnapshot {
  const s = core.s;
  return {
    schedules: s.all("schedule"),
    occurrences: s.all("occurrence"),
    timeline: timeline(s),
  };
}

export function librarySnapshot(core: Suo): LibrarySnapshot {
  const s = core.s;
  return {
    files: s.all("file", undefined, 300),
    snapshots: snapshotList(s),
    norms: visibleNorms(s),
    memoryErrors: core.memory.files.errors.length,
  };
}

export function automationSnapshot(core: Suo): AutomationSnapshot {
  const s = core.s;
  return {
    rules: s.all("rule"),
    skills: s.all("skill").map(sanitize),
    connectors: s.all("connector").map((row) => core.mcp.summary(row)),
  };
}

export function webSettingsSnapshot(core: Suo): WebSettingsSnapshot {
  return { searchServices: core.search.services() };
}

export function fullSnapshot(core: Suo): Snapshot {
  return {
    ...shellSnapshot(core),
    ...workSnapshot(core),
    ...calendarSnapshot(core),
    ...librarySnapshot(core),
    ...automationSnapshot(core),
    ...webSettingsSnapshot(core),
    channels: Object.fromEntries(
      Object.entries(core.channels).map(([name, channel]) => [
        name,
        channel.status(),
      ]),
    ),
    feeds: core.feeds.list(),
    email: core.email.status(),
  };
}
