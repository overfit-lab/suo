import { updateInbox } from "../inbox.ts";
import type { ActionHandler } from "./types.ts";

const inboxOperations = [
  "read",
  "unread",
  "archive",
  "restore",
  "readAll",
  "archiveRead",
] as const;

export const inboxActions: Record<string, ActionHandler> = Object.fromEntries(
  inboxOperations.map((operation) => [
    "inbox." + operation,
    ({ core, args }: Parameters<ActionHandler>[0]) =>
      updateInbox(core.s, operation, args),
  ]),
);
