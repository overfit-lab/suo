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
  delta: TurnContext;
  opened: (id: string) => void;
}

export interface SessionTimeline {
  scope: string;
  signature: (through: number, exclude?: string, steerRun?: string) => string;
  positions: Map<string, number>;
  after: number;
}

const owned = /^session_[a-f0-9]{20}$/;

function sessionRoot(store: Store) {
  return join(store.home, "runtime-sessions");
}

export function pruneSessions(store: Store) {
  const directory = sessionRoot(store);
  if (!existsSync(directory)) return;
  const retained = new Set(
    store.all("runtimeSession").map((item) => String(item.folder)),
  );
  for (const folder of readdirSync(directory))
    if (owned.test(folder) && !retained.has(folder))
      rmSync(join(directory, folder), { recursive: true, force: true });
}

function discardSession(store: Store, record: Item) {
  store.del(record.id);
  const folder = String(record.folder);
  if (owned.test(folder)) {
    const dir = join(sessionRoot(store), folder);
    store.events.emit("session.discarded", dir);
    rmSync(dir, { recursive: true, force: true });
  }
}

export function invalidateSessions(
  store: Store,
  conversationId?: string,
  taskId?: string,
) {
  const archived =
    !!conversationId && !!store.get(conversationId)?.archived;
  for (const record of store.all("runtimeSession")) {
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
  for (const record of store.all("runtimeSession")) {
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

function lease(
  store: Store,
  key: string,
  policy: string,
  context: TurnContext,
  resume: (saved: Item) => TurnContext | undefined,
) {
  const saved = store.get(key);
  const directoryOf = (folder: string) => join(sessionRoot(store), folder);
  const delta =
    saved &&
    saved.policy === policy &&
    owned.test(String(saved.folder)) &&
    existsSync(directoryOf(String(saved.folder)))
      ? resume(saved)
      : undefined;
  const folder = delta ? String(saved!.folder) : uid("session");
  const directory = directoryOf(folder);
  if (saved) {
    if (delta) store.del(key);
    else discardSession(store, saved);
  }
  let handle: string | undefined;
  let retained = false;
  const binding: SessionBinding = {
    directory,
    previous: delta ? String(saved!.sessionId) : undefined,
    delta: delta ?? context,
    opened(id) {
      handle = id;
      binding.previous = id;
      binding.delta = { ...context, history: undefined, earlier: undefined };
    },
  };
  return {
    binding,
    folder,
    save(fields: Record<string, unknown>) {
      if (!handle) return;
      store.put(
        "runtimeSession",
        {
          ...fields,
          sessionId: handle,
          folder,
          policy,
          backend: fields.backend,
        },
        key,
      );
      retained = true;
    },
    dispose() {
      if (!retained) {
        store.events.emit("session.discarded", directory);
        rmSync(directory, { recursive: true, force: true });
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
  const key = "runtime_" + digest(["task", task.id]);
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
  const current = lease(store, key, policy, context, () => ({
    ...context,
    previousGoal: undefined,
    previousResult: undefined,
  }));
  return {
    binding: current.binding,
    dispose(keep: boolean) {
      try {
        const live = store.get(task.id);
        const conversation = store.get(String(task.conversationId));
        if (
          keep &&
          conversation &&
          !conversation.archived &&
          live &&
          !live.closed &&
          live.runId === task.runId &&
          (live.status === "running" ||
            turnLimitReached(live.status, live.budget) ||
            live.status === "cost_exhausted")
        )
          current.save({
            scopeType: "task",
            scopeId: task.id,
            conversationId: task.conversationId,
            taskId: task.id,
            backend,
          });
      } finally {
        current.dispose();
      }
    },
  };
}

export function subagentSession(
  store: Store,
  run: Item,
  backend: string,
  context: TurnContext,
  tools: Tools,
  adapter: unknown,
) {
  const key = "runtime_" + digest(["run", run.id]);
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
  const current = lease(store, key, policy, context, () => ({
    ...context,
    previousGoal: undefined,
    previousResult: undefined,
  }));
  return {
    binding: current.binding,
    dispose(keep: boolean) {
      try {
        const live = store.get(run.id);
        const conversation = store.get(String(run.conversationId));
        if (
          keep &&
          conversation &&
          !conversation.archived &&
          live &&
          !live.closed &&
          (live.status === "running" ||
            turnLimitReached(live.status, live.budget) ||
            live.status === "cost_exhausted")
        )
          current.save({
            scopeType: "run",
            scopeId: run.id,
            conversationId: run.conversationId,
            taskId: run.taskId ?? undefined,
            backend,
          });
      } finally {
        current.dispose();
      }
    },
  };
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
    if (
      context.omitted ||
      Number(saved.through) < timeline.after ||
      saved.signature !== timeline.signature(Number(saved.through))
    )
      return;
    return {
      ...context,
      earlier: undefined,
      omitted: false,
      history: context.history?.filter(
        (row) => (timeline.positions.get(row.id) ?? 0) > Number(saved.through),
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
