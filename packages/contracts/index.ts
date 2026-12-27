import type { Activity } from "./activity.ts";
import { taskTarget } from "./tasks.ts";
import { z } from "zod";
import type { QqChannelStatus } from "./qq.ts";
import type { WeixinChannelStatus } from "./weixin.ts";
import type { ChannelStatusBase } from "./channels.ts";
import type { FeedSubscription } from "./feed.ts";
import type { EmailStatus } from "./email.ts";
import { idSchema } from "./ids.ts";
import { capabilityRequest } from "./capability.ts";
import {
  createConversation,
  conversationChanges,
  mainConversationId,
} from "./conversation.ts";

export type { QqUnauthorizedOpenid } from "./qq.ts";
export type {
  ChannelStatusBase,
  ChannelRuntime,
  ConfigurableChannelRuntime,
} from "./channels.ts";
export type {
  FeedSubscription,
  FeedItem,
  FeedSourceType,
  FeedArticleResult,
} from "./feed.ts";
export type {
  MemoryItem,
  MemoryScope,
  MemoryStatus,
  MemoryTier,
} from "./memory.ts";
export type { EmailStatus, EmailConfigureInput } from "./email.ts";
export {
  idSchema,
  capabilityRequest,
  createConversation,
  conversationChanges,
  mainConversationId,
};
export type {
  Capability,
  CapabilityRequest,
  AgentRole,
  Authority,
  WorkspaceAccess,
  WorkspaceGrant,
} from "./capability.ts";
export type {
  WorkspaceMode,
  ConversationVisibility,
  ConversationRecord,
  CreateConversationInput,
} from "./conversation.ts";
export {
  primaryCapability,
  subagentCapability,
  workerCapability,
} from "./capability.ts";

export interface Item {
  id: string;
  kind: string;
  conversationId: string;
  title: string;
  created: number;
  updated: number;
  revision: number;
  [key: string]: any;
}

export function isUserSource(source: string) {
  return (
    source === "web" ||
    source === "cli" ||
    source === "qq" ||
    source === "weixin"
  );
}

export type ChannelStatus = QqChannelStatus;
export type { WeixinChannelStatus };

export interface Message {
  activity?: Activity;
  reference?: { conversationId: string; id: string; text: string } | null;
  id: string;
  conversationId: string;
  seq: number;
  role: "user" | "assistant" | "system";
  text: string;
  created: number;
  source: string;
  status: string;
  meta: Record<string, any>;
}

export type InboxFilter = "active" | "unread" | "archive";

export interface NeedsYouTask {
  id: string;
  conversationId: string;
  title: string;
  question?: string;
  updated: number;
}

export interface NeedsYouMemory {
  id: string;
  conversationId: string;
  key: string;
  name?: string;
  content: string;
  pendingContent?: string;
  revision: number;
  updated: number;
}

export interface ShellSnapshot {
  conversations: Item[];
  inbox: { total: number; unread: number };
  approvals: Item[];
  waitingTasks: NeedsYouTask[];
  pendingMemories: NeedsYouMemory[];
  projects: Item[];
  preferences: Record<string, string>;
  backends: string[];
  workerBackends: string[];
  providerNames: Record<string, string>;
  keys: string[];
  activeTaskCount: number;
  cursor: number;
}

export interface WorkSnapshot {
  tasks: Item[];
  attempts: Item[];
  commitments: Item[];
  intentions: Item[];
}

export interface CalendarSnapshot {
  schedules: Item[];
  occurrences: Item[];
  timeline: {
    outcome?: string;
    id: string;
    kind: string;
    conversationId: string;
    title: string;
    at: number;
    until?: number;
    status: string;
  }[];
}

export interface LibrarySnapshot {
  files: Item[];
  snapshots: {
    id: string;
    projectId: string;
    created: number;
    revision: number;
  }[];
  norms: { id: string; projectId: string; title: string; conversationId?: string }[];
  memoryErrors: number;
}

export interface AutomationSnapshot {
  rules: Item[];
  skills: Item[];
  connectors: Item[];
}

export interface WebSettingsSnapshot {
  searchServices: { id: string; local: boolean; environment: boolean }[];
}

export interface Snapshot
  extends ShellSnapshot,
    WorkSnapshot,
    CalendarSnapshot,
    LibrarySnapshot,
    AutomationSnapshot,
    WebSettingsSnapshot {
  channels?: Record<string, ChannelStatusBase>;
  feeds?: FeedSubscription[];
  email?: EmailStatus;
  [k: string]: any;
}

export { workspaceDirectory } from "./workspace.ts";

export const postMessage = z
  .object({
    text: z.string().trim().max(65536).default(""),
    clientMessageId: idSchema,
    attachmentIds: z.array(idSchema).max(12).default([]),
    historyRevision: z.number().int().nonnegative().optional(),
    replyTo: idSchema.optional(),
    mode: z.enum(["queue", "steer"]).default("steer"),
  })
  .strict()
  .refine((d) => d.text || d.attachmentIds.length, "Message cannot be empty");

const rewindTarget = z.object({
  messageId: idSchema,
  lastMessageId: idSchema,
  clientMessageId: idSchema,
});
export const rewindMessage = z.discriminatedUnion("mode", [
  rewindTarget.extend({ mode: z.literal("rewind") }).strict(),
  rewindTarget.extend({ mode: z.literal("retry") }).strict(),
]);

export const createTaskInput = z
  .object({
    target:taskTarget,
    title: z.string().trim().min(1).max(120),
    goal: z.string().trim().min(1).max(65536),
    projectId: idSchema.optional(),
    workspaceMode: z.enum(["shared", "isolated", "temp"]).default("shared"),
    capability: capabilityRequest,
    auto: z.boolean().default(true),
    notify: z
      .enum(["on_done", "on_all_done", "note", "none"])
      .optional(),
    backend: z.string().max(180).optional(),
    model: z.string().trim().min(1).max(300).optional(),
    effort: z.string().trim().min(1).max(100).optional(),
    files: z.array(idSchema).max(12).optional(),
    budget: z.unknown().optional(),
  })
  .strict();

export { commands, slashHelp } from "./commands.ts";
export { backendLabels, labelOf, stateLabels } from "./labels.ts";
