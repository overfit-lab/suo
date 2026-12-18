import { ensure } from "../../storage/index.ts";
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

function createTopic({ core, chat, args }: ActionContext) {
  ensure(args.title?.trim(), "请输入话题名称");
  const topic = core.chats.topic(chat, args.title);
  core.chats.change(chat, { focus: topic.id, fixed: true });
  return topic;
}

function mergeTopics({ core, chat, args, id, need, conversation }: ActionContext) {
  const { s, chats } = core;
  const from = need("topic");
  const into = s.need(args.into, "topic");
  ensure(
    from.chat === chat && into.chat === chat && id !== into.id,
    "话题无效",
  );
  return s.tx(() => {
    for (const message of s.messages(
      chat,
      Number.MAX_SAFE_INTEGER,
      100000,
      id,
    ))
      chats.link(chat, message.id, into.id);
    const unresolved = s.need(id);
    const latest = s.need(into.id);
    s.patch(into.id, {
      decisions: [...(latest.decisions || []), ...(unresolved.decisions || [])],
      checkpoint: [latest.checkpoint, unresolved.checkpoint]
        .filter(Boolean)
        .join("\n"),
    });
    if (conversation.focus === id) chats.change(chat, { focus: into.id });
    s.del(id);
    return { ok: true };
  });
}

export const topicActions: Record<string, ActionHandler> = {
  "chat.reference": chatReference,
  "topic.move": ({ core, chat, args, id }) => {
    core.chats.link(chat, args.messageId, id);
    return { ok: true };
  },
  "topic.new": createTopic,
  "topic.merge": mergeTopics,
};
