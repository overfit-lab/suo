import type { Item, Message } from "./api";

export type DeliveryMode = "now" | "queue" | "steer";

export interface LiveReply {
  id: string;
  text: string;
  activity?: Message["activity"];
}

export interface Feed {
  messages: Message[];
  live: LiveReply | null;
  historyRevision: number;
  revision?: number;
}

export interface MessageRequest {
  mode: DeliveryMode;
  text: string;
  attachmentIds: string[];
  replyTo?: string;
  focusRevision?: number;
  historyRevision?: number;
  clientMessageId: string;
}

export interface MessageReceipt {
  messageId: string;
  seq: number;
  chat: string;
  eventCursor: number;
  delivery: "queued" | "steering";
  message: Message;
}

export interface PendingFailure {
  reason: string;
  status: number;
}

export interface PendingMessage {
  clientMessageId: string;
  text: string;
  attachments: Item[];
  replyTo?: Message;
  mode: DeliveryMode;
  createdAt: number;
  state: "sending" | "failed";
  request: MessageRequest;
  failure?: PendingFailure;
}

export interface MessageDraft {
  text: string;
  attachments: Item[];
  replyTo?: Message;
  mode: DeliveryMode;
}

export interface Revisions {
  focusRevision?: number;
  historyRevision?: number;
}

export function createRequest(
  draft: MessageDraft,
  clientMessageId: string,
  revisions: Revisions,
): MessageRequest {
  return {
    mode: draft.mode,
    text: draft.text,
    attachmentIds: draft.attachments.map((item) => item.id),
    replyTo: draft.replyTo?.id,
    focusRevision: revisions.focusRevision,
    historyRevision: revisions.historyRevision,
    clientMessageId,
  };
}

export function pendingRow(pending: PendingMessage, chat: string): Message {
  return {
    id: "pending_" + pending.clientMessageId,
    chat,
    seq: 0,
    role: "user",
    text: pending.text,
    created: pending.createdAt,
    source: "web",
    status: pending.state,
    meta: {
      pending: true,
      clientMessageId: pending.clientMessageId,
      files: pending.attachments.map((item) => item.id),
      replyTo: pending.replyTo?.id,
    },
  };
}

export function pendingMessages(
  pending: PendingMessage[],
  messages: Message[],
): PendingMessage[] {
  const confirmed = new Set<string>();
  for (const row of messages) {
    const id = row.meta.clientMessageId;
    if (typeof id === "string") confirmed.add(id);
  }
  return pending.filter((item) => !confirmed.has(item.clientMessageId));
}

export function mergeMessage(feed: Feed, message: Message): Feed {
  if (feed.messages.some((row) => row.id === message.id)) return feed;
  const clientMessageId = message.meta.clientMessageId;
  if (
    typeof clientMessageId === "string" &&
    feed.messages.some((row) => row.meta.clientMessageId === clientMessageId)
  )
    return feed;
  return {
    ...feed,
    messages: [...feed.messages, message].sort(
      (left, right) => left.seq - right.seq,
    ),
  };
}

export function applyDelta(
  feed: Feed | undefined,
  delta: { id: string; delta: string },
): Feed | undefined {
  if (!feed) return feed;
  const previous =
    feed.live?.id === delta.id ? feed.live : { id: delta.id, text: "" };
  return {
    ...feed,
    live: { ...previous, text: previous.text + delta.delta },
  };
}
