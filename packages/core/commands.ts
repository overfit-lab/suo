import { mainConversationId } from "../contracts/conversation.ts";
import { Problem, ensure } from "../storage/index.ts";
import type { Suo } from "./index.ts";
import { ruleActions } from "./actions/rule.ts";
import { skillActions } from "./actions/skill.ts";
import { conversationActions } from "./actions/conversation.ts";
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
  ...conversationActions,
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

export async function action<T = any>(
  core: Suo,
  conversationId: string,
  op: string,
  args: Record<string, unknown> = {},
): Promise<T> {
  const handler = handlers[op];
  if (!handler) throw new Problem("未知操作");
  const effective =
    conversationId === "new" &&
    globalActionPrefixes.some((prefix) =>
      prefix.endsWith(".") ? op.startsWith(prefix) : op === prefix,
    )
      ? mainConversationId
      : conversationId;
  const conversation = core.s.need(effective, "conversation");
  const id = typeof args.id === "string" ? args.id : "";
  const expectedRevision =
    typeof args.expectedRevision === "number"
      ? args.expectedRevision
      : undefined;
  const need = (kind: string) => {
    const row = core.s.need(id, kind);
    ensure(
      !expectedRevision || expectedRevision === row.revision,
      "数据已变更",
      409,
    );
    return row;
  };
  return (await handler({
    core,
    conversationId: effective,
    conversation,
    args,
    id,
    expectedRevision: expectedRevision ?? 0,
    need,
  })) as T;
}
