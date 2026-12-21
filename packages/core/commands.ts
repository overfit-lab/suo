import { Problem } from "../storage/index.ts";
import { ensure } from "../storage/index.ts";
import type { Suo } from "./index.ts";
import { ruleActions } from "./actions/rule.ts";
import { skillActions } from "./actions/skill.ts";
import { chatActions } from "./actions/chat.ts";
import { taskActions } from "./actions/task.ts";
import { inboxActions } from "./actions/inbox.ts";
import { memoryActions } from "./actions/memory.ts";
import { projectActions } from "./actions/project.ts";
import { mcpActions } from "./actions/mcp.ts";
import { configAction } from "./actions/settings.ts";
import type { ActionHandler } from "./actions/types.ts";

export { slash } from "./slash.ts";
export { backend } from "./actions/backend.ts";

const handlers: Record<string, ActionHandler> = {
  ...ruleActions,
  ...skillActions,
  ...chatActions,
  ...taskActions,
  ...inboxActions,
  ...memoryActions,
  ...projectActions,
  ...mcpActions,
  config: configAction,
};

const globalActionPrefixes = [
  "config",
  "inbox.",
  "mcp.",
  "project.",
  "snapshot.",
  "norm.",
];

export async function action(
  core: Suo,
  chat: string,
  op: string,
  args: any,
): Promise<any> {
  const handler = handlers[op];
  if (!handler) throw new Problem("未知操作");
  const effectiveChat =
    chat === "new" &&
    globalActionPrefixes.some((prefix) =>
      prefix.endsWith(".") ? op.startsWith(prefix) : op === prefix,
    )
      ? "main"
      : chat;
  const conversation = core.s.need(effectiveChat, "chat");
  const id = args.id;
  const expectedRevision = args.expectedRevision;
  const need = (kind: string) => {
    const row = core.s.need(id, kind);
    ensure(
      !expectedRevision || expectedRevision === row.revision,
      "数据已变更",
      409,
    );
    return row;
  };
  return handler({
    core,
    chat: effectiveChat,
    conversation,
    args,
    id,
    expectedRevision,
    need,
  });
}
