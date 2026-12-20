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

export function invalidateSessions(store: Store, chat?: string) {
  for (const record of store.all("nativeSession", chat))
    discardSession(store, record);
}

export function invalidateProjectSessions(store: Store, projectId: string) {
  for (const chat of store.all("chat"))
    if (chat.projectId === projectId) invalidateSessions(store, chat.id);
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
  const saved = store.get(key);
  const reusable =
    saved &&
    !context.omitted &&
    saved.policy === policy &&
    saved.through >= timeline.after &&
    saved.signature === timeline.signature(saved.through) &&
    owned.test(saved.folder) &&
    existsSync(join(store.home, "sessions", saved.folder));
  const folder = reusable ? saved.folder : uid("session");
  const directory = join(store.home, "sessions", folder);
  const delta = reusable
    ? {
        ...context,
        earlier: undefined,
        omitted: false,
        history: context.history?.filter(
          (row) => timeline.positions.get(row.id)! > saved.through,
        ),
      }
    : context;
  if (saved) {
    if (reusable) store.del(key);
    else discardSession(store, saved);
  }
  let handle: string | undefined;
  const binding: SessionBinding = {
    directory,
    previous: reusable ? saved.sessionId : undefined,
    delta,
    opened(id) {
      handle = id;
    },
  };
  let retained = false;
  return {
    binding,
    commit(through: number, runId: string) {
      const current = executionChat(store, chat.id);
      if (
        !handle ||
        !context.history ||
        !workspaceUnchanged() ||
        current.archived ||
        current.projectId !== chat.projectId
      )
        return;
      if (project && store.get(project.id)?.binding !== project.binding) return;
      if (
        store.msg(message.id).meta.suppressed ||
        before !== timeline.signature(through - 1, message.id, runId)
      )
        return;
      store.put(
        "nativeSession",
        {
          chat: chat.id,
          backend,
          sessionId: handle,
          folder,
          through,
          policy,
          signature: timeline.signature(through, ""),
        },
        key,
      );
      retained = true;
    },
    dispose() {
      if (!retained) rmSync(directory, { recursive: true, force: true });
    },
  };
}
