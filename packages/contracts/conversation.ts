import { z } from "zod";
import { idSchema } from "./ids.ts";

/** Stable id of the always-present main conversation. */
export const mainConversationId = "main";

export const workspaceModes = ["shared", "isolated"] as const;
export type WorkspaceMode = (typeof workspaceModes)[number];
export const workspaceModeLabels: Record<WorkspaceMode, string> = {
  shared: "共享工作区",
  isolated: "隔离副本",
};

export const conversationVisibility = ["private", "shared"] as const;
export type ConversationVisibility = (typeof conversationVisibility)[number];
export const visibilityLabels: Record<ConversationVisibility, string> = {
  private: "私人对话",
  shared: "共享对话",
};

export const forkSelection = z
  .object({
    throughSeq: z.number().int().positive().optional(),
    messageIds: z.array(idSchema).min(1).max(64).optional(),
  })
  .strict()
  .refine(
    (source) => !(source.throughSeq && source.messageIds),
    "请选择一种分叉方式",
  );

export const forkSource = forkSelection.safeExtend({
  conversationId: idSchema,
});

export const createConversation = z
  .object({
    title: z.string().trim().max(120).optional(),
    projectId: idSchema.optional(),
    workspaceMode: z.enum(workspaceModes).default("shared"),
    forkFrom: forkSource.optional(),
    parentId: idSchema.optional(),
    backend: z.string().max(180).optional(),
    model: z.string().min(1).max(300).nullable().optional(),
    effort: z.string().min(1).max(100).nullable().optional(),
    permission: z.string().min(1).max(180).optional(),
    preset: z.string().trim().min(1).max(48).optional(),
    background: z.boolean().optional(),
    isolatedContext: z.boolean().optional(),
  })
  .strict();
export type CreateConversationInput = z.infer<typeof createConversation>;

export const startConversationInput = z.strictObject({
  conversation: createConversation,
  agent: z
    .strictObject({
      model: z.string().max(300).nullable().optional(),
      effort: z.string().max(100).nullable().optional(),
      permission: z.string().max(180).nullable().optional(),
    })
    .optional(),
  text: z.string().max(65536),
  clientMessageId: idSchema,
});
export type StartConversationInput = z.infer<typeof startConversationInput>;

export const conversationChanges = z
  .object({
    title: z.string().trim().min(1).max(120),
    pinned: z.boolean(),
    archived: z.boolean(),
    parentId: idSchema.nullable(),
    background: z.boolean(),
    backend: z.string().max(180),
    model: z.string().min(1).max(300).nullable(),
    effort: z.string().min(1).max(100).nullable(),
    permission: z.string().min(1).max(180).nullable(),
    expectedRevision: z.number(),
    expectedAgentRevision: z.number().int().nonnegative(),
  })
  .partial()
  .strict();

export type ForkPoint = {
  throughSeq?: number;
  messageIds?: string[];
  position: number;
  after: number;
};

/** Persisted fields of a conversation item. */
export type ConversationRecord = {
  title: string;
  named: boolean;
  projectId: string;
  workspaceMode: WorkspaceMode;
  workspaceId?: string;
  parentId?: string;
  visibility: ConversationVisibility;
  permission: string;
  archived: boolean;
  pinned: boolean;
  lastSeq: number;
  read: number;
  preview: string;
  activity: number;
  historyRevision: number;
  agentRevision: number;
  backend?: string;
  model?: string | null;
  effort?: string | null;
  preset?: string;
  background?: boolean;
  isolatedContext?: boolean;
  forkPoint?: ForkPoint;
  by?: string;
};
