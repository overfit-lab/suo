import type { Activity } from "./activity.ts";
import { z } from "zod";
import type { QqUnauthorizedOpenid } from "./qq.ts";
import type { FeedSubscription } from "./feed.ts";
import type { EmailStatus } from "./email.ts";
export type { QqUnauthorizedOpenid } from "./qq.ts";
export type { FeedSubscription, FeedItem, FeedSourceType, FeedArticleResult } from "./feed.ts";
export type { EmailStatus, EmailWakeMode, EmailConfigureInput } from "./email.ts";
export interface Item {
  id: string;
  kind: string;
  chat: string;
  title: string;
  created: number;
  updated: number;
  revision: number;
  [key: string]: any;
}
export function isUserSource(source: string) {
  return source === "web" || source === "cli" || source === "qq";
}
export interface ChannelStatus {
  enabled: boolean;
  configured: boolean;
  running: boolean;
  connected: boolean;
  appId: string;
  sandbox: boolean;
  allowedUsers: string[];
  allowedUsersSource: "local" | "environment" | "none";
  unauthorizedOpenids: QqUnauthorizedOpenid[];
  secretSource: "local" | "environment" | "none";
  lastError?: string;
}
export interface ChannelRuntime {
  start(): Promise<void> | void;
  stop(): Promise<void> | void;
  status(): ChannelStatus;
}
export interface Message {
  activity?: Activity;
  reference?: { chat: string; id: string; text: string } | null;
  id: string;
  chat: string;
  seq: number;
  role: "user" | "assistant" | "system";
  text: string;
  created: number;
  source: string;
  status: string;
  meta: Record<string, any>;
}
export interface Snapshot {
  chats: Item[];
  tasks: Item[];
  files: Item[];
  memoryErrors: number;
  intentions: Item[];
  inbox: { total: number; unread: number };
  schedules: Item[];
  occurrences: Item[];
  timeline: {
    outcome?: string;
    id: string;
    kind: string;
    chat: string;
    title: string;
    at: number;
    until?: number;
    status: string;
  }[];
  snapshots: {
    id: string;
    projectId: string;
    created: number;
    revision: number;
  }[];
  projects: Item[];
  norms: { id: string; projectId: string; title: string }[];
  rules: Item[];
  skills: Item[];
  connectors: Item[];
  approvals: Item[];
  attempts: Item[];
  preferences: Record<string, string>;
  channels?: Record<string, ChannelStatus>;
  feeds?: FeedSubscription[];
  email?: EmailStatus;
  backends: string[];
  workerBackends: string[];
  searchServices: { id: string; local: boolean; environment: boolean }[];
  keys: string[];
  cursor: number;
  [k: string]: any;
}
export { workspaceDirectory } from "./workspace.ts";

export const workspaceAccess = z.enum(["read", "write", "shell"]);
export type WorkspaceAccess = z.infer<typeof workspaceAccess>;
export const taskAccess = z
  .object({
    web: z.boolean().default(false).describe("Allow web"),
    workspace: workspaceAccess
      .or(z.literal("none"))
      .optional()
      .describe("read, write, shell or none"),
  })
  .strict();
export const idSchema = z.string().regex(/^[\w-]{1,100}$/);
export const postMessage = z
  .object({
    projectId: idSchema.optional(),
    text: z.string().trim().max(65536).default(""),
    clientMessageId: idSchema,
    attachmentIds: z.array(idSchema).max(12).default([]),
    historyRevision: z.number().int().nonnegative().optional(),
    replyTo: idSchema.optional(),
    mode: z.enum(["now", "queue", "steer"]).default("now"),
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
  rewindTarget
    .extend({ mode: z.literal("edit"), text: z.string().trim().max(65536) })
    .strict(),
]);
export const createChat = z
  .object({
    title: z.string().trim().max(120).optional(),
    relation: z.enum(["new", "sub"]).default("new"),
    mode: z.enum(["fork", "fresh"]).default("fresh"),
    parentId: idSchema.optional(),
    sourceConversationId: idSchema.optional(),
    throughSeq: z.number().int().positive().optional(),
    work_in: idSchema.optional(),
    workspace: z.enum(["new", "share"]).optional(),
    backend: z.string().max(180).optional(),
    prompt: z.string().max(65536).optional(),
  })
  .strict();
export { commands, slashHelp } from "./commands.ts";
export { backendLabels, labelOf, stateLabels } from "./labels.ts";
