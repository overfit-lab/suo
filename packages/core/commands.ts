import { Problem } from "../storage/index.ts";
import { ensure } from "../storage/index.ts";
import type { Suo } from "./index.ts";
import { ruleActions } from "./actions/rule.ts";
import { skillActions } from "./actions/skill.ts";
import { topicActions } from "./actions/topic.ts";
import { taskActions } from "./actions/task.ts";
import { inboxActions } from "./actions/inbox.ts";
import { memoryActions } from "./actions/memory.ts";
import { projectActions } from "./actions/project.ts";
import { mcpActions } from "./actions/mcp.ts";
import { configAction } from "./actions/settings.ts";
import type { ActionContext, ActionHandler } from "./actions/types.ts";

export { slash } from "./slash.ts";
export { backend } from "./actions/backend.ts";

const handlers: Record<string, ActionHandler> = {
  ...ruleActions,
  ...skillActions,
  ...topicActions,
  ...taskActions,
  ...inboxActions,
  ...memoryActions,
  ...projectActions,
  ...mcpActions,
  config: configAction,
};

export async function action(
  core: Suo,
  chat: string,
  op: string,
  args: any,
): Promise<any> {
  const conversation = core.s.need(chat, "chat");
  const id = args.id;
  const expectedRevision = args.expectedRevision;
  const need = (kind: string) => {
    const row = core.s.need(id, kind);
    if (kind === "skill")
      ensure(row.chat === chat, "请选择当前聊天的技能", 403);
    ensure(
      !expectedRevision || expectedRevision === row.revision,
      "数据已变更",
      409,
    );
    return row;
  };
  const handler = handlers[op];
  if (!handler) throw new Problem("未知操作");
  return handler({
    core,
    chat,
    conversation,
    args,
    id,
    expectedRevision,
    need,
  });
}
