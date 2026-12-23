import { ensure } from "../../storage/index.ts";
import { compactConversation } from "../compaction.ts";
import type { ActionContext, ActionHandler } from "./types.ts";

function conversationReference({
  core,
  conversationId,
  args,
  id,
  conversation,
}: ActionContext) {
  const { s } = core;
  const messageId = String(args.messageId ?? "");
  const message = s.msg(messageId);
  const target = s.need(id, "conversation");
  ensure(
    !target.archived &&
      id !== conversationId &&
      target.visibility === conversation.visibility &&
      message.conversationId === conversationId &&
      !message.meta.suppressed &&
      message.status === "done",
    "请确认来源和目标对话",
  );
  return s.add(id, "system", "引用 · " + conversation.title, {
    reference: message.id,
    from: conversationId,
  });
}

function conversationCompact({ core, conversationId }: ActionContext) {
  return compactConversation(core, conversationId);
}

export const conversationActions: Record<string, ActionHandler> = {
  "conversation.reference": conversationReference,
  "conversation.compact": conversationCompact,
};
