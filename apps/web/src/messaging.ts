import type { Item, Message } from "./api";
import type { ContextUsage } from "../../../packages/context/usage";
import { slashEntries } from "../../../packages/contracts/commands.ts";

export type DeliveryMode = "queue" | "steer";

interface LiveReply {
  id: string;
  text: string;
  activity?: Message["activity"];
}

export interface Feed {
  messages: Message[];
  live: LiveReply | null;
  context?: ContextUsage;
  historyRevision: number;
  revision?: number;
}

interface MessageRequest {
  projectId?: string;
  mode: DeliveryMode;
  text: string;
  attachmentIds: string[];
  replyTo?: string;
  historyRevision?: number;
  clientMessageId: string;
}

export interface MessageReceipt {
  messageId: string;
  seq: number;
  chat: string;
  eventCursor: number;
  delivery: "running" | "queued" | "steering";
  runId?: string;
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
  projectId?: string;
  text: string;
  attachments: Item[];
  replyTo?: Message;
  mode: DeliveryMode;
}

interface Revisions {
  historyRevision?: number;
}

export function createRequest(
  draft: MessageDraft,
  clientMessageId: string,
  revisions: Revisions,
): MessageRequest {
  return {
    mode: draft.mode,
    ...(draft.projectId ? { projectId: draft.projectId } : {}),
    text: draft.text,
    attachmentIds: draft.attachments.map((item) => item.id),
    replyTo: draft.replyTo?.id,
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
      projectId: pending.request.projectId,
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

export function mergeMessage(
  feed: Feed,
  message: Message,
  runId?: string,
): Feed {
  const live =
    message.status === "running" && runId
      ? (feed.live ?? { id: runId, text: "" })
      : feed.live;
  if (feed.messages.some((row) => row.id === message.id)) {
    return live === feed.live ? feed : { ...feed, live };
  }
  const clientMessageId = message.meta.clientMessageId;
  if (
    typeof clientMessageId === "string" &&
    feed.messages.some((row) => row.meta.clientMessageId === clientMessageId)
  ) {
    return live === feed.live ? feed : { ...feed, live };
  }
  return {
    ...feed,
    live,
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

export const slashPages = new Map([
  ["/task list", "任务"],
  ["/schedule list", "日程"],
  ["/search", "搜索"],
  ["/files", "文件"],
  ["/memory list", "记忆"],
  ["/rule list", "行为树"],
  ["/project list", "项目"],
  ["/settings", "设置"],
]);

export const slashSuggestions: [string, string][] = (() => {
  const map = new Map<string, string>(slashPages);
  for (const [name, parameters, description] of slashEntries("web")) {
    if (!map.has(name))
      map.set(name, parameters ? `${description}（${parameters}）` : description);
  }
  return [...map];
})();
