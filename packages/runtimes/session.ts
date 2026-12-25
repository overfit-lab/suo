import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { turnLimitReached } from "../contracts/policies.ts";
import { digest, uid, type Store } from "../storage/index.ts";
import {
  SESSION_KIND,
  discardSession,
  invalidateProjectSessions,
  invalidateSessions,
  isOwnedSessionFolder,
  pruneSessions,
  recordFolder,
  removeSessionDirectory,
  sessionRoot,
} from "../storage/sessions.ts";
import type { Item } from "../contracts/index.ts";
import type { TurnContext } from "../context/assembly.ts";
import {
  planSessionContext,
  readDeliveredContext,
  type DeliveredContext,
} from "../context/sessionDelta.ts";
import type { RunContext } from "../contracts/run.ts";
import type { Tools } from "../contracts/tools.ts";

export {
  discardSession,
  invalidateProjectSessions,
  invalidateSessions,
  pruneSessions,
  recordFolder,
  removeSessionDirectory,
  sessionRoot,
};

export interface SessionBinding {
  directory: string;
  previous?: string;
  previousFingerprint?: string;
  fingerprint?: string;
  delta: TurnContext;
  dispatching?: () => void;
  accepted?: () => void;
  compacted?: () => void;
  opened: (id: string, fingerprint?: string) => void;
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
  delivered?: DeliveredContext;
  taskId?: string;
}

type SessionSaveFields = Omit<
  RuntimeSessionRecord,
  "sessionId" | "folder" | "policy" | "fingerprint" | "delivered"
>;

function recordSessionId(record: Item | undefined) {
  return record &&
    typeof record.sessionId === "string" &&
    record.sessionId.length > 0
    ? record.sessionId
    : undefined;
}

function runtimeRecord(
  fields: SessionSaveFields,
  handle: string | undefined,
  folder: string,
  policy: string,
  fingerprint: string | undefined,
  delivered: DeliveredContext | undefined,
): RuntimeSessionRecord | undefined {
  if (!handle || !isOwnedSessionFolder(folder)) return undefined;
  return {
    ...fields,
    sessionId: handle,
    folder,
    policy,
    ...(fingerprint ? { fingerprint } : {}),
    ...(delivered ? { delivered } : {}),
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
  const savedDelivered = resumed
    ? readDeliveredContext(saved?.delivered)
    : undefined;
  const planned = planSessionContext(delta ?? context, savedDelivered);
  let nextDelivered: DeliveredContext | undefined = planned.nextDelivered;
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
    delta: planned.delta,
    compacted() {
      nextDelivered = undefined;
      binding.delta = { ...context, history: undefined, handoff: undefined };
    },
    opened(id, fingerprint) {
      handle = id;
      binding.previous = id;
      if (fingerprint) binding.fingerprint = fingerprint;
      binding.delta = planSessionContext(
        { ...context, history: undefined, handoff: undefined },
        nextDelivered,
      ).delta;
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
      nextDelivered,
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

function workspaceIdentity(workspace: TurnContext["workspace"]) {
  if (!workspace) return undefined;
  return {
    id: workspace.id,
    kind: workspace.kind,
    title: workspace.title,
    directory: workspace.directory,
    projectId: workspace.projectId,
    ssh: workspace.ssh,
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
    workspaceIdentity(context.workspace),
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
    workspaceIdentity(context.workspace),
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
