import { existsSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { Item } from "../contracts/index.ts";
import type { Store } from "./index.ts";

export const SESSION_KIND = "runtimeSession";
const owned = /^session_[a-f0-9]{20}$/;

export const bindingKey = (id: string) => `binding_${id}`;

export function sessionRoot(store: Store) {
  return join(store.home, "runtime-sessions");
}

export function isOwnedSessionFolder(folder: unknown): folder is string {
  return typeof folder === "string" && owned.test(folder);
}

export function recordFolder(record: Item | undefined) {
  return record && isOwnedSessionFolder(record.folder)
    ? record.folder
    : undefined;
}

export function removeSessionDirectory(store: Store, folder: unknown) {
  if (!isOwnedSessionFolder(folder)) return;
  const directory = join(sessionRoot(store), folder);
  store.events.emit("session.discarded", directory);
  rmSync(directory, { recursive: true, force: true });
}

export function discardSession(store: Store, record: Item) {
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
    if (!isOwnedSessionFolder(folder) || retained.has(folder)) continue;
    rmSync(join(directory, folder), { recursive: true, force: true });
  }
}

export function invalidateSessions(
  store: Store,
  conversationId?: string,
  taskId?: string,
) {
  const archived = !!conversationId && !!store.get(conversationId)?.archived;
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

export function hasActiveConversationSession(
  store: Store,
  conversationId: string,
  revisionAtOpen: number,
) {
  const state = store.get(bindingKey(conversationId));
  const saved = state?.nativeId && store.get(state.nativeId);
  if (
    state?.uncertain ||
    !saved ||
    saved.boundary !== state.boundary ||
    saved.revisionAtOpen !== revisionAtOpen
  )
    return undefined;
  const folder = recordFolder(saved);
  if (folder && existsSync(join(sessionRoot(store), folder)))
    return saved as Item;
  return undefined;
}
