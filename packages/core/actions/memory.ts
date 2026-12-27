import type { ActionHandler } from "./types.ts";

const memoryChanges = [
  "confirm",
  "dismiss",
  "archive",
  "restore",
  "forget",
  "update",
  "move",
  "pin",
  "unpin",
] as const;

export const memoryActions: Record<string, ActionHandler> = {
  "memory.add": ({ core, conversationId, args }) =>
    core.memory.add(conversationId, args),
  ...Object.fromEntries(
    memoryChanges.map((change) => [
      "memory." + change,
      ({ core, conversationId, args }: Parameters<ActionHandler>[0]) =>
        core.memory.change(conversationId, change, args),
    ]),
  ),
  "commitment.close": ({ core, need }) =>
    core.s.patch(need("commitment").id, {
      status: "completed",
      proof: "用户确认完成",
    }),
};
