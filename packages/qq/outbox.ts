import { digest, type Store } from "../storage/index.ts";
import type { Item } from "../contracts/index.ts";
import type { QqDelivery, QqReply } from "./messages.ts";
import { QQ_CONVERSATION } from "./messages.ts";
import { QQ_TEXT_LIMIT } from "./chunk.ts";
import { planQqMessage } from "./markdown.ts";
import type { QqFormat, QqOutgoing, QqOutgoingMedia } from "./types.ts";

export const QQ_DELIVERY_KIND = "qqDelivery";

export type QqDeliveryPart =
  | { kind: "text"; text: string; format: QqFormat }
  | { kind: "media"; media: QqOutgoingMedia };

export function buildQqOutgoing(
  reply: Pick<QqReply, "openid" | "msgId">,
  part: QqDeliveryPart,
  passive: boolean,
  msgSeq: number,
): QqOutgoing {
  return part.kind === "media"
    ? {
        openid: reply.openid,
        text: "",
        media: part.media,
        msgId: passive ? reply.msgId : undefined,
        msgSeq,
        passive,
      }
    : {
        openid: reply.openid,
        text: part.text,
        format: part.format,
        msgId: passive ? reply.msgId : undefined,
        msgSeq,
        passive,
      };
}

function isDeliveryPart(value: unknown): value is QqDeliveryPart {
  if (!value || typeof value !== "object") return false;
  const part = value as Record<string, unknown>;
  if (part.kind === "text")
    return (
      typeof part.text === "string" &&
      (part.format === "text" || part.format === "markdown")
    );
  if (part.kind === "media" && part.media && typeof part.media === "object") {
    const media = part.media as Record<string, unknown>;
    return (
      (media.fileType === 1 ||
        media.fileType === 2 ||
        media.fileType === 3 ||
        media.fileType === 4) &&
      typeof media.filePath === "string" &&
      typeof media.fileName === "string"
    );
  }
  return false;
}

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
  let parts: QqDeliveryPart[] = Array.isArray(row.parts)
    ? row.parts.filter(isDeliveryPart)
    : [];
  if (!parts.length) {
    const built: QqDeliveryPart[] = [];
    if (reply.text.trim()) {
      const planned = planQqMessage(reply.text, {
        format: delivery.type === "message.done" ? "markdown" : "text",
        limit: QQ_TEXT_LIMIT,
      });
      for (const chunk of planned.chunks)
        built.push({ kind: "text", text: chunk, format: planned.format });
    }
    for (const media of reply.media) built.push({ kind: "media", media });
    if (!built.length) {
      s.patch(id, { status: "skipped", error: "回复内容为空" });
      return;
    }
    parts = built;
    s.patch(id, { parts, totalChunks: parts.length });
  }
  return { parts };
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
