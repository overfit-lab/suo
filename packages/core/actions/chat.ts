import { ensure } from "../../storage/index.ts";
import { compactChat } from "../../context/usage.ts";
import type { ActionContext, ActionHandler } from "./types.ts";

function chatReference({ core, chat, args, id, conversation }: ActionContext) {
  const { s } = core;
  const message = s.msg(args.messageId);
  const target = s.need(id, "chat");
  ensure(
    !target.archived &&
      id !== chat &&
      message.chat === chat &&
      !message.meta.suppressed &&
      message.status === "done",
    "请确认来源和目标聊天",
  );
  return s.add(id, "system", "引用 · " + conversation.title, {
    reference: message.id,
    from: chat,
  });
}

function chatCompact({ core, chat }: ActionContext) {
  return compactChat(core.s, chat);
}

export const chatActions: Record<string, ActionHandler> = {
  "chat.reference": chatReference,
  "chat.compact": chatCompact,
};
