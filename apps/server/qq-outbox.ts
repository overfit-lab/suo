import { digest, type Store } from "../../packages/storage/index.ts";
import type { Item } from "../../packages/contracts/index.ts";
import type { QqDelivery, QqReply } from "./qq-messages.ts";
import { QQ_CONVERSATION } from "./qq-messages.ts";
import { QQ_TEXT_LIMIT } from "./qq-chunk.ts";
import { planQqMessage } from "./qq-markdown.ts";
import type { QqFormat } from "./qq-types.ts";

export const QQ_DELIVERY_KIND = "qqDelivery";

export function qqDeliveryKey(delivery: QqDelivery) {
  return "qqDelivery_" + digest([delivery.type, delivery.ref]);
}

export function ensureQqDelivery(s: Store, delivery: QqDelivery) {
  const id = qqDeliveryKey(delivery);
  const existing = s.get(id);
  if (!existing || existing.kind !== QQ_DELIVERY_KIND) {
    s.put(
      QQ_DELIVERY_KIND,
      {
        conversationId: QQ_CONVERSATION,
        delivery,
        status: "pending",
        nextChunk: 0,
        sentChunks: 0,
        format: delivery.type === "message.done" ? "markdown" : "text",
      },
      id,
    );
  }
  return id;
}

export function loadQqDeliveryPlan(
  s: Store,
  id: string,
  row: Item,
  reply: QqReply,
  delivery: QqDelivery,
) {
  let chunks: string[] = Array.isArray(row.chunks)
    ? row.chunks.filter((chunk): chunk is string => typeof chunk === "string")
    : [];
  let format: QqFormat = row.format === "markdown" ? "markdown" : "text";
  if (!chunks.length) {
    const planned = planQqMessage(reply.text, {
      format: delivery.type === "message.done" ? "markdown" : "text",
      limit: QQ_TEXT_LIMIT,
    });
    chunks = planned.chunks;
    format = planned.format;
    if (!chunks.length) {
      s.patch(id, { status: "skipped", error: "回复内容为空" });
      return;
    }
    s.patch(id, { chunks, format, totalChunks: chunks.length });
  }
  return { chunks, format };
}

export function markQqDeliveryProgress(
  s: Store,
  id: string,
  nextChunk: number,
  refMsgIdx?: string,
) {
  s.patch(id, {
    status: "pending",
    nextChunk,
    sentChunks: nextChunk,
    ...(refMsgIdx ? { refMsgIdx } : {}),
  });
}

export function markQqDeliveryError(
  s: Store,
  id: string,
  status: "failed" | "skipped",
  index: number,
  error: string,
) {
  s.patch(id, {
    status,
    nextChunk: index,
    sentChunks: index,
    error,
  });
}

export function completeQqDelivery(
  s: Store,
  id: string,
  delivery: QqDelivery,
  reply: QqReply,
  sent: number,
) {
  const approval =
    delivery.type === "approval.created" ? s.get(delivery.ref) : undefined;
  const current = s.get(id);
  s.tx(() => {
    s.put(
      "qqSent",
      {
        conversationId: QQ_CONVERSATION,
        delivery,
        replyTo: reply.messageId,
        chunks: sent,
        ...(approval && {
          refMsgIdx: current?.refMsgIdx,
          approvalHash: approval.hash,
          approvalRevision: approval.revision,
        }),
        partial: false,
      },
      "qq_sent_" + delivery.ref,
    );
    s.patch(id, { status: "sent", nextChunk: sent, sentChunks: sent });
  });
}
