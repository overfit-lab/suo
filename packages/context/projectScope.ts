import { AsyncLocalStorage } from "node:async_hooks";
import type { Item, Message } from "../contracts/index.ts";
import { ensure, type Store } from "../storage/index.ts";

// Concurrent turns and delegated work share the main chat, each with its own project.
const active = new AsyncLocalStorage<
  { store: Store; projectId: string } | undefined
>();
export function withProject<T>(
  store: Store,
  chat: string,
  projectId: string | undefined,
  run: () => T,
) {
  return active.run(
    chat === "main" && projectId ? { store, projectId } : undefined,
    run,
  );
}
export function messageProject(
  s: Store,
  chat: Item,
  source: string,
  id?: string,
) {
  if (id === undefined) return;
  ensure(
    chat.id === "main" &&
      !chat.shared &&
      (source === "web" || source === "cli"),
    "请在主对话中选择本次使用的项目",
    403,
  );
  const project = s.need(id, "project");
  ensure(project.binding, "请先连接项目", 409);
  return { projectId: project.id, projectBinding: project.binding };
}
export function withMessageProject<T>(store: Store, m: Message, run: () => T) {
  return withProject(store, m.chat, m.meta.projectId, run);
}
export function executionChat(s: Store, chat: string): Item {
  const row = s.need(chat, "chat");
  const context = active.getStore();
  if (context?.store !== s || chat !== "main") return row;
  return { ...row, projectId: context.projectId };
}
export function checkMessageProject(s: Store, m: Message) {
  if (!m.meta.projectId) return;
  const current = s.get(m.meta.projectId);
  ensure(
    current?.kind === "project" &&
      current.binding &&
      current.binding === m.meta.projectBinding,
    "项目连接已更改，请重新选择项目后发送",
    409,
  );
}
// ACP and MCP callbacks may enter from a separate transport's async context.
export function bindProjectCall<T extends (...args: any[]) => any>(call: T): T {
  const context = active.getStore();
  return ((...args: Parameters<T>) =>
    active.run(context, () => call(...args))) as T;
}
