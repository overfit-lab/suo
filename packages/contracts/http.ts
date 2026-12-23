import type { z } from "zod";
import type { ContextUsage } from "../context/usage.ts";
import type {
  CreateConversationInput,
  conversationChanges,
} from "./conversation.ts";
import type { Item, Message, postMessage, rewindMessage } from "./index.ts";
import type { ReplyPart } from "./events.ts";

export type MessageRequest = z.infer<typeof postMessage>;
export type RewindRequest = z.infer<typeof rewindMessage>;
export type ConversationPatch = z.input<typeof conversationChanges>;
export type DeliveryMode = MessageRequest["mode"];

export interface MessageReceipt {
  messageId: string;
  seq: number;
  conversationId: string;
  eventCursor: number;
  delivery: "running" | "queued" | "steering";
  runId?: string;
  message: Message;
}

export interface MessageDraft {
  text: string;
  attachments: Item[];
  replyTo?: Message;
  mode: DeliveryMode;
}

export interface LiveReply {
  id: string;
  text: string;
  parts?: ReplyPart[];
  afterSeq?: number;
  activity?: Message["activity"];
}

export interface Feed {
  messages: Message[];
  live: LiveReply | null;
  context?: ContextUsage;
  historyRevision: number;
  revision?: number;
  cursor?: number;
}

export interface StartConversationBody {
  conversation: CreateConversationInput;
  agent?: {
    model?: string | null;
    effort?: string | null;
    permission?: string | null;
  };
  clientMessageId: string;
  text: string;
}

export interface StartConversationResult {
  conversationId: string;
}

export interface MessageDetail {
  msg: Message;
}

export interface RewindResult {
  conversationId: string;
  through: number;
}

export interface CommandResult {
  confirm?: boolean;
  text?: string;
  hash?: string;
  revision?: number;
  open?: string;
  page?: string;
  section?: string;
}

export interface InboxPage {
  rows: Item[];
  next: string | null;
}

/**
 * Conversation edits that only touch assistant fields must be scoped by the
 * assistant revision, matching `conversationChanges` on the server.
 */
export const conversationAgentFields = [
  "backend",
  "model",
  "effort",
  "permission",
] as const;

export function conversationPatchPayload(
  changes: ConversationPatch,
  row: Pick<Item, "revision"> & { agentRevision?: number },
): ConversationPatch {
  const keys = Object.keys(changes);
  const agentOnly =
    keys.length > 0 &&
    keys.every((key) =>
      (conversationAgentFields as readonly string[]).includes(key),
    );
  return agentOnly
    ? { ...changes, expectedAgentRevision: row.agentRevision ?? 0 }
    : { ...changes, expectedRevision: row.revision };
}

export function rewindPayload(
  mode: RewindRequest["mode"],
  base: { messageId: string; clientMessageId: string; lastMessageId: string },
  text = "",
): RewindRequest {
  return mode === "edit"
    ? { ...base, mode, text }
    : { ...base, mode };
}
