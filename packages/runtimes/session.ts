import { executionChat } from "../context/projectScope.ts";
import { join } from "node:path";
import { existsSync, readdirSync, rmSync } from "node:fs";
import { digest, uid, type Store } from "../storage/index.ts";
import type { historyFor } from "../context/recap.ts";
import type { Item, Message } from "../contracts/index.ts";
import type { TurnContext } from "../context/assembly.ts";
import type { Tools } from "../tools/index.ts";
import { sameMount } from "../tools/guidance.ts";

export interface SessionBinding {
  directory: string;
  previous?: string;
  delta: TurnContext;
  opened: (id: string) => void;
}

const owned = /^session_[a-f0-9]{20}$/;
export function pruneSessions(store: Store) {
  const directory = join(store.home, "sessions");
  if (!existsSync(directory)) return;
  const retained = new Set(
    store.all("nativeSession").map((item) => item.folder),
  );
  for (const folder of readdirSync(directory))
    if (owned.test(folder) && !retained.has(folder))
      rmSync(join(directory, folder), { recursive: true, force: true });
}
function discardSession(store: Store, record: Item) {
  store.del(record.id);
  if (owned.test(record.folder))
    rmSync(join(store.home, "sessions", record.folder), {
      recursive: true,
      force: true,
    });
}

export function invalidateSessions(
  store: Store,
  chat?: string,
  taskId?: string,
) {
  for (const record of store.all("nativeSession", chat))
    if (!taskId || record.taskId === taskId) discardSession(store, record);
}

export function invalidateProjectSessions(store: Store, projectId: string) {
  for (const chat of store.all("chat"))
    if (chat.projectId === projectId) invalidateSessions(store, chat.id);
}

function lease(
  store: Store,
  key: string,
  policy: string,
  context: TurnContext,
  resume: (saved: Item) => TurnContext | undefined,
) {
  const saved = store.get(key);
  const delta =
    saved &&
    saved.policy === policy &&
    owned.test(saved.folder) &&
    existsSync(join(store.home, "sessions", saved.folder))
      ? resume(saved)
      : undefined;
  const folder = delta ? saved!.folder : uid("session");
  const directory = join(store.home, "sessions", folder);
  if (saved) {
    if (delta) store.del(key);
    else discardSession(store, saved);
  }
  let handle: string | undefined;
  let retained = false;
  const binding: SessionBinding = {
    directory,
    previous: delta ? saved!.sessionId : undefined,
    delta: delta ?? context,
    opened(id) {
      handle = id;
      binding.previous = id;
      binding.delta = { ...context, history: undefined, earlier: undefined };
    },
  };
  return {
    binding,
    save(fields: Record<string, unknown>) {
      if (!handle) return;
      store.put(
        "nativeSession",
        { ...fields, sessionId: handle, folder, policy },
        key,
      );
      retained = true;
    },
    dispose() {
      if (!retained) rmSync(directory, { recursive: true, force: true });
    },
  };
}

export function workerSession(
  store: Store,
  task: Item,
  backend: string,
  context: TurnContext,
  tools: Tools,
  adapter: unknown,
  branch?: string,
) {
  const key = "native_" + digest(["worker", task.id, branch]);
  const policy = digest([
    backend,
    adapter,
    task.model,
    task.effort,
    task.targetChat,
    task.binding,
    task.authority,
    task.permissionRevision,
    task.access,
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
  const unchanged = sameMount(tools);
  return {
    binding: current.binding,
    dispose(keep: boolean) {
      try {
        if (
          keep &&
          unchanged() &&
          !store.need(task.chat).archived &&
          store.get(task.id)?.status === "running"
        )
          current.save({ chat: task.chat, taskId: task.id, backend });
      } finally {
        current.dispose();
      }
    },
  };
}

export function conversationSession(
  store: Store,
  message: Message,
  chat: Item,
  backend: string,
  context: TurnContext,
  tools: Tools,
  fields: string[],
  adapter: unknown,
  timeline: ReturnType<typeof historyFor>["timeline"],
) {
  const key = "native_" + digest([chat.id, backend, timeline.scope]);
  const workspaceUnchanged = sameMount(tools);
  const project = store.get(chat.projectId);
  const policy = digest([
    adapter,
    chat.model,
    chat.effort,
    chat.historyRevision,
    chat.compactThrough,
    project?.id,
    project?.binding,
    context.workspace?.directory,
    context.workspace?.ssh,
    context.userInstructions,
    context.workspace?.guide,
    fields,
    context.identity,
    context.memory,
    context.memoryIndex,
    context.unavailable,
    context.snapshot,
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
      saved.through < timeline.after ||
      saved.signature !== timeline.signature(saved.through)
    )
      return;
    return {
      ...context,
      earlier: undefined,
      omitted: false,
      history: context.history?.filter(
        (row) => timeline.positions.get(row.id)! > saved.through,
      ),
    };
  });
  return {
    binding: current.binding,
    commit(through: number, runId: string) {
      const live = executionChat(store, chat.id);
      if (
        !context.history ||
        !workspaceUnchanged() ||
        live.archived ||
        live.projectId !== chat.projectId
      )
        return;
      if (project && store.get(project.id)?.binding !== project.binding) return;
      if (
        store.msg(message.id).meta.suppressed ||
        before !== timeline.signature(through - 1, message.id, runId)
      )
        return;
      current.save({
        chat: chat.id,
        backend,
        through,
        signature: timeline.signature(through, ""),
      });
    },
    dispose: current.dispose,
  };
}
