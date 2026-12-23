const draftPrefix = "draft:";
const newConversationOptionsKey = "new-conversation-options";
const lastChatKey = "suo:lastChat";
const collapsedKey = "nav:collapsed";
const sidebarKey = "side";

function read(storage: "local" | "session", key: string): string | null {
  try {
    const target =
      storage === "local" ? globalThis.localStorage : globalThis.sessionStorage;
    return target?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function write(
  storage: "local" | "session",
  key: string,
  value: string,
): boolean {
  try {
    const target =
      storage === "local" ? globalThis.localStorage : globalThis.sessionStorage;
    if (!target) return false;
    target.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

function remove(storage: "local" | "session", key: string): void {
  try {
    const target =
      storage === "local" ? globalThis.localStorage : globalThis.sessionStorage;
    target?.removeItem(key);
  } catch {
    // Storage can be unavailable in restricted contexts.
  }
}

export const storageKeys = {
  draft: (chatId: string) => draftPrefix + chatId,
  newConversationOptions: newConversationOptionsKey,
  lastChat: lastChatKey,
  collapsed: collapsedKey,
  sidebar: sidebarKey,
} as const;

export function getDraft(chatId: string): string {
  return read("local", storageKeys.draft(chatId)) ?? "";
}

export function setDraft(chatId: string, text: string): void {
  if (text) write("local", storageKeys.draft(chatId), text);
  else remove("local", storageKeys.draft(chatId));
}

export function removeDraft(chatId: string): void {
  remove("local", storageKeys.draft(chatId));
}

export function getNewConversationOptions(): string | null {
  return read("session", newConversationOptionsKey);
}

export function setNewConversationOptions(value: string): void {
  write("session", newConversationOptionsKey, value);
}

export function removeNewConversationOptions(): void {
  remove("session", newConversationOptionsKey);
}

export function getLastChat(): string {
  return read("session", lastChatKey) || "main";
}

export function setLastChat(chatId: string): void {
  if (!chatId || chatId === "new") return;
  write("session", lastChatKey, chatId);
}

export function getCollapsedChats(): Record<string, boolean> {
  const raw = read("local", collapsedKey);
  if (!raw) return {};
  try {
    const value = JSON.parse(raw) as unknown;
    return value && typeof value === "object"
      ? (value as Record<string, boolean>)
      : {};
  } catch {
    return {};
  }
}

export function setCollapsedChats(value: Record<string, boolean>): void {
  write("local", collapsedKey, JSON.stringify(value));
}

export function getSidebar(): string | undefined {
  return read("local", sidebarKey) ?? undefined;
}

export function setSidebar(value: "open" | "closed"): void {
  write("local", sidebarKey, value);
}
