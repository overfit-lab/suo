import { existsSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { turnLimitReached } from "../contracts/policies.ts";
import { digest, uid, type Store } from "../storage/index.ts";
import type { Item, Message } from "../contracts/index.ts";
import type { TurnContext } from "../context/assembly.ts";
import type { RunContext } from "../contracts/run.ts";
import type { Tools } from "../tools/index.ts";

export interface SessionBinding {
  directory: string;
  previous?: string;
  previousFingerprint?: string;
  fingerprint?: string;
  delta: TurnContext;
  opened: (id: string, fingerprint?: string) => void;
}

export interface SessionTimeline {
  scope: string;
  signature: (through: number, exclude?: string, steerRun?: string) => string;
  positions: Map<string, number>;
  after: number;
}

export type SessionScope = "task" | "run" | "conversation";

export class SessionIncompatibleError extends Error {
  constructor(message = "Session history must be reloaded") {
    super(message);
    this.name = "SessionIncompatibleError";
  }
}

export type SessionResumeFailure = "aborted" | "corrupt" | "incompatible" | "transient";

function errorDetails(error: unknown, seen = new Set<unknown>()): string {
  if (!error || seen.has(error)) return "";
  seen.add(error);
  if (typeof error === "string") return error;
  if (typeof error !== "object") return String(error);
  const value = error as {
    message?: unknown;
    code?: unknown;
    errcode?: unknown;
    cause?: unknown;
  };
  const parts: string[] = [];
  if (typeof value.message === "string") parts.push(value.message);
  if (typeof value.code === "string" || typeof value.code === "number")
    parts.push(String(value.code));
  if (value.errcode === 11 || value.errcode === 26) parts.push("SQLITE_CORRUPT");
  const cause = errorDetails(value.cause, seen);
  if (cause) parts.push(cause);
  return parts.join(" ");
}

/** 只把明确的损坏或状态不兼容判为可重建；其余错误保留现场。 */
export function classifySessionResumeError(
  error: unknown,
  signal?: AbortSignal,
): SessionResumeFailure {
  if (signal?.aborted) return "aborted";
  if (error instanceof SessionIncompatibleError) return "incompatible";
  const details = errorDetails(error);
  if (
    /SQLITE_(?:NOTADB|CORRUPT)|file is not a database|database disk image is malformed|malformed|not a database|unsupported file format|no such table|no such column/i.test(
      details,
    )
  )
    return "corrupt";
  return "transient";
}

export interface RuntimeSessionRecord {
  scopeType: SessionScope;
  scopeId: string;
  conversationId: string;
  backend: string;
  sessionId: string;
  folder: string;
  policy: string;
  fingerprint?: string;
  taskId?: string;
  through?: number;
  signature?: string;
}

type SessionSaveFields = Omit<
  RuntimeSessionRecord,
  "sessionId" | "folder" | "policy" | "fingerprint"
>;

const SESSION_KIND = "runtimeSession";
const owned = /^session_[a-f0-9]{20}$/;

function sessionRoot(store: Store) {
  return join(store.home, "runtime-sessions");
}

function isOwnedFolder(folder: unknown): folder is string {
  return typeof folder === "string" && owned.test(folder);
}

function recordFolder(record: Item | undefined) {
  return record && isOwnedFolder(record.folder) ? record.folder : undefined;
}

function recordSessionId(record: Item | undefined) {
  return record &&
    typeof record.sessionId === "string" &&
    record.sessionId.length > 0
    ? record.sessionId
    : undefined;
}

function removeSessionDirectory(store: Store, folder: unknown) {
  if (!isOwnedFolder(folder)) return;
  const directory = join(sessionRoot(store), folder);
  store.events.emit("session.discarded", directory);
  rmSync(directory, { recursive: true, force: true });
}

function discardSession(store: Store, record: Item) {
  if (store.get(record.id)) store.del(record.id);
  removeSessionDirectory(store, recordFolder(record));
}

export function pruneSessions(store: Store) {
  const directory = sessionRoot(store);
  if (!existsSync(directory)) return;
  const retained = new Set(
    store
      .all(SESSION_KIND)
      .map((item) => recordFolder(item))
      .filter((folder): folder is string => !!folder),
  );
  for (const folder of readdirSync(directory)) {
    if (!isOwnedFolder(folder) || retained.has(folder)) continue;
    rmSync(join(directory, folder), { recursive: true, force: true });
  }
}

export function invalidateSessions(
  store: Store,
  conversationId?: string,
  taskId?: string,
) {
  const archived =
    !!conversationId && !!store.get(conversationId)?.archived;
  for (const record of store.all(SESSION_KIND)) {
    if (taskId) {
      if (record.taskId === taskId) discardSession(store, record);
      continue;
    }
    if (!conversationId) {
      discardSession(store, record);
      continue;
    }
    if (record.conversationId !== conversationId) continue;
    if (archived) discardSession(store, record);
    else if (record.scopeType !== "task") discardSession(store, record);
  }
}

export function invalidateProjectSessions(store: Store, projectId: string) {
  for (const record of store.all(SESSION_KIND)) {
    if (record.scopeType === "conversation") {
      if (store.get(String(record.conversationId))?.projectId === projectId)
        discardSession(store, record);
      continue;
    }
    if (record.taskId) {
      if (store.get(String(record.taskId))?.projectId === projectId)
        discardSession(store, record);
      continue;
    }
    if (record.scopeType === "run") {
      if (store.get(String(record.scopeId))?.projectId === projectId)
        discardSession(store, record);
    }
  }
}

function runtimeRecord(
  fields: SessionSaveFields,
  handle: string | undefined,
  folder: string,
  policy: string,
  fingerprint: string | undefined,
): RuntimeSessionRecord | undefined {
  if (!handle || !isOwnedFolder(folder)) return undefined;
  return {
    ...fields,
    sessionId: handle,
    folder,
    policy,
    ...(fingerprint ? { fingerprint } : {}),
  };
}

function lease(
  store: Store,
  key: string,
  policy: string,
  context: TurnContext,
  resume: (saved: Item) => TurnContext | undefined,
) {
  const saved = store.get(key);
  const savedFolder = recordFolder(saved);
  const savedSessionId = recordSessionId(saved);
  const directoryOf = (folder: string) => join(sessionRoot(store), folder);
  const resumable =
    !!saved &&
    saved.policy === policy &&
    !!savedFolder &&
    !!savedSessionId &&
    existsSync(directoryOf(savedFolder));
  const delta = resumable ? resume(saved) : undefined;
  const resumed = !!delta && !!saved;
  if (saved && !resumed) discardSession(store, saved);
  const folder = resumed ? savedFolder! : uid("session");
  const directory = directoryOf(folder);
  let handle: string | undefined;
  let retained = false;
  const binding: SessionBinding = {
    directory,
    previous: resumed ? savedSessionId : undefined,
    previousFingerprint:
      resumed && typeof saved?.fingerprint === "string"
        ? saved.fingerprint
        : undefined,
    delta: delta ?? context,
    opened(id, fingerprint) {
      handle = id;
      binding.previous = id;
      if (fingerprint) binding.fingerprint = fingerprint;
      binding.delta = { ...context, history: undefined, earlier: undefined };
    },
  };
  function save(fields: SessionSaveFields) {
    if (retained) return;
    const record = runtimeRecord(
      fields,
      handle,
      folder,
      policy,
      binding.fingerprint,
    );
    if (!record) return;
    store.put(SESSION_KIND, { ...record }, key);
    retained = true;
  }
  function dispose() {
    if (retained) return;
    // 恢复中的瞬时失败保留旧记录与目录，让下一次仍可继续。
    if (resumed && !handle) return;
    const live = store.get(key);
    if (live && live.folder === folder) store.del(key);
    removeSessionDirectory(store, folder);
  }
  return { binding, save, dispose };
}

interface RunSessionSpec {
  store: Store;
  keyParts: unknown[];
  policy: string;
  context: TurnContext;
  scopeType: "task" | "run";
  scopeId: string;
  conversationId: string;
  taskId?: string;
  backend: string;
  retain: () => boolean;
}

function runSession(spec: RunSessionSpec) {
  const key = "runtime_" + digest(spec.keyParts);
  const current = lease(spec.store, key, spec.policy, spec.context, () => ({
    ...spec.context,
    previousGoal: undefined,
    previousResult: undefined,
  }));
  return {
    binding: current.binding,
    dispose(keep: boolean) {
      try {
        if (keep && spec.retain())
          current.save({
            scopeType: spec.scopeType,
            scopeId: spec.scopeId,
            conversationId: spec.conversationId,
            ...(spec.taskId ? { taskId: spec.taskId } : {}),
            backend: spec.backend,
          });
      } finally {
        current.dispose();
      }
    },
  };
}

export function workerSession(
  store: Store,
  task: Item,
  run: RunContext,
  backend: string,
  context: TurnContext,
  tools: Tools,
  adapter: unknown,
) {
  const policy = digest([
    backend,
    adapter,
    task.model,
    task.effort,
    task.projectId,
    task.binding,
    task.authority,
    task.mode,
    task.capability,
    run.workspace?.id,
    run.workspace?.root,
    context.workspace,
    context.userInstructions,
    context.instructions,
    Object.keys(tools),
  ]);
  return runSession({
    store,
    keyParts: ["task", task.id],
    policy,
    context,
    scopeType: "task",
    scopeId: task.id,
    conversationId: String(task.conversationId),
    taskId: task.id,
    backend,
    retain: () => {
      const live = store.get(task.id);
      const conversation = store.get(String(task.conversationId));
      return !!(
        conversation &&
        !conversation.archived &&
        live &&
        !live.closed &&
        live.runId === task.runId &&
        (live.status === "running" ||
          turnLimitReached(live.status, live.budget) ||
          live.status === "cost_exhausted")
      );
    },
  });
}

export function subagentSession(
  store: Store,
  run: Item,
  backend: string,
  context: TurnContext,
  tools: Tools,
  adapter: unknown,
) {
  const policy = digest([
    backend,
    adapter,
    run.model,
    run.effort,
    run.projectId,
    run.workspaceId,
    run.authority,
    run.mode,
    run.capability,
    context.workspace,
    context.userInstructions,
    context.instructions,
    Object.keys(tools),
  ]);
  return runSession({
    store,
    keyParts: ["run", run.id],
    policy,
    context,
    scopeType: "run",
    scopeId: run.id,
    conversationId: String(run.conversationId),
    taskId: run.taskId ? String(run.taskId) : undefined,
    backend,
    retain: () => {
      const live = store.get(run.id);
      const conversation = store.get(String(run.conversationId));
      return !!(
        conversation &&
        !conversation.archived &&
        live &&
        !live.closed &&
        (live.status === "running" ||
          turnLimitReached(live.status, live.budget) ||
          live.status === "cost_exhausted")
      );
    },
  });
}

export function conversationSession(
  store: Store,
  message: Message,
  conversation: Item,
  backend: string,
  context: TurnContext,
  tools: Tools,
  fields: string[],
  adapter: unknown,
  timeline: SessionTimeline,
) {
  const key = "runtime_" + digest([conversation.id, timeline.scope]);
  const workspace = conversation.workspaceId
    ? store.get(String(conversation.workspaceId))
    : undefined;
  const policy = digest([
    backend,
    adapter,
    conversation.model,
    conversation.effort,
    conversation.historyRevision,
    conversation.compactThrough,
    conversation.projectId,
    conversation.workspaceId,
    workspace?.binding,
    workspace?.root,
    workspace?.identity,
    context.workspace?.guide,
    context.workspace?.skills,
    fields,
    context.identity,
    context.memory,
    context.memoryIndex,
    context.unavailable,
    context.seed,
    context.skills,
    context.extra,
    context.instructions,
    Object.entries(tools).map(([name, tool]) => [
      name,
      tool.description,
      tool.parameters,
    ]),
  ]);
  const before = timeline.signature(Number.MAX_SAFE_INTEGER);
  const current = lease(store, key, policy, context, (saved) => {
    const through = Number(saved.through);
    if (
      context.omitted ||
      !Number.isFinite(through) ||
      through < timeline.after ||
      typeof saved.signature !== "string" ||
      saved.signature !== timeline.signature(through)
    )
      return;
    return {
      ...context,
      earlier: undefined,
      omitted: false,
      history: context.history?.filter(
        (row) => (timeline.positions.get(row.id) ?? 0) > through,
      ),
    };
  });
  return {
    binding: current.binding,
    commit(through: number, runId: string) {
      const live = store.get(conversation.id);
      if (
        !context.history ||
        !live ||
        live.archived ||
        live.workspaceId !== conversation.workspaceId
      )
        return;
      if (workspace && store.get(String(workspace.id))?.binding !== workspace.binding)
        return;
      if (
        store.msg(message.id).meta.suppressed ||
        before !== timeline.signature(through - 1, message.id, runId)
      )
        return;
      current.save({
        scopeType: "conversation",
        scopeId: conversation.id,
        conversationId: conversation.id,
        backend,
        through,
        signature: timeline.signature(through, ""),
      });
    },
    dispose: current.dispose,
  };
}
