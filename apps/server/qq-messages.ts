import type { Suo } from "../../packages/core/index.ts";
import { digest, type Store } from "../../packages/storage/index.ts";
import type { QqIncoming, QqStoredConfig } from "./qq-types.ts";
import {
  approvalList,
  approvalReminder,
  pendingApproval,
  QQ_APPROVAL_QUERY,
} from "./qq-approvals.ts";

// Every account belongs to the same person. Only the return address varies.
export const QQ_CHAT = "main";
export type QqDelivery = {
  type: "message.done" | "approval.created" | "query";
  ref: string;
};

export function acceptQqMessage(
  core: Suo,
  config: QqStoredConfig,
  incoming: QqIncoming,
): QqDelivery | undefined {
  const { appId, sandbox } = config;
  const { openid, msgId, text, receivedAt } = incoming;
  const clientMessageId = "qq_reply_" + digest([appId, sandbox, openid, msgId]);
  const { s } = core;
  return s.tx(() => {
    if (s.get(clientMessageId)) return;
    const query = text === QQ_APPROVAL_QUERY;
    const messageId = query
      ? undefined
      : core.submit(QQ_CHAT, { text, clientMessageId, mode: "queue" }, "qq")
          .messageId;
    s.put(
      "qqReply",
      {
        chat: QQ_CHAT,
        messageId,
        appId,
        sandbox,
        openid,
        msgId,
        receivedAt,
        seq: 0,
      },
      clientMessageId,
    );
    if (query) return { type: "query", ref: clientMessageId };
  });
}

function replyContent(s: Store, { type, ref }: QqDelivery, now: number) {
  if (type === "approval.created") {
    const approval = s.get(ref);
    if (pendingApproval(approval, now)) return approvalReminder(s, approval);
    return;
  }
  if (type === "query")
    return { messageId: undefined, text: approvalList(s, now) };
  const message = s.findMessage(ref);
  if (
    message?.chat !== QQ_CHAT ||
    message.role === "user" ||
    message.meta.taskReport ||
    !message.meta.replyTo
  )
    return;
  return { messageId: String(message.meta.replyTo), text: message.text };
}

export function prepareQqReply(
  s: Store,
  delivery: QqDelivery,
  config: QqStoredConfig,
  now: number,
) {
  const content = replyContent(s, delivery, now);
  if (!content?.text.trim()) return;
  const { messageId, text } = content;
  let id = delivery.ref;
  if (messageId) {
    const request = s.findMessage(messageId);
    if (
      request?.chat !== QQ_CHAT ||
      request.source !== "qq" ||
      request.role !== "user" ||
      !request.meta.clientMessageId
    )
      return;
    id = request.meta.clientMessageId;
  }
  const reply = s.get(id);
  if (
    reply?.kind !== "qqReply" ||
    reply.messageId !== messageId ||
    !config.enabled ||
    reply.appId !== config.appId ||
    reply.sandbox !== config.sandbox ||
    !config.allowedUsers.includes(reply.openid)
  )
    return;
  const { openid, msgId, receivedAt } = reply;
  return { id, openid, msgId, receivedAt, messageId, text };
}

export type QqReply = NonNullable<ReturnType<typeof prepareQqReply>>;

export function nextQqSequence(s: Store, reply: QqReply): number {
  const row = s.need(reply.id, "qqReply");
  const seq = row.seq + 1;
  s.patch(row.id, { seq }, row.revision);
  return seq;
}
