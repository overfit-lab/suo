import type { ActionHandler } from "./types.ts";

const memoryChanges = [
  "confirm",
  "archive",
  "restore",
  "forget",
  "update",
  "move",
  "pin",
  "unpin",
] as const;

export const memoryActions: Record<string, ActionHandler> = {
  "memory.add": ({ core, chat, args }) => core.memory.add(chat, args),
  ...Object.fromEntries(
    memoryChanges.map((change) => [
      "memory." + change,
      ({ core, chat, args }: Parameters<ActionHandler>[0]) =>
        core.memory.change(chat, change, args),
    ]),
  ),
  "commitment.close": ({ core, need }) =>
    core.s.patch(need("commitment").id, {
      status: "completed",
      proof: "用户确认完成",
    }),
};
