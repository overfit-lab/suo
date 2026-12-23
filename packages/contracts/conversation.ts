import { z } from "zod";
import { idSchema } from "./ids.ts";

export const conversationKinds = ["main", "work"] as const;
export type ConversationKind = (typeof conversationKinds)[number];
export const conversationKindLabels: Record<ConversationKind, string> = {
  main: "主对话",
  work: "工作对话",
};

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

export const forkSource = z
  .object({
    conversationId: idSchema,
    throughSeq: z.number().int().positive(),
  })
  .strict();

export const createConversation = z
  .object({
    title: z.string().trim().max(120).optional(),
    projectId: idSchema.optional(),
    workspaceMode: z.enum(workspaceModes).default("shared"),
    parentId: idSchema.optional(),
    forkFrom: forkSource.optional(),
    backend: z.string().max(180).optional(),
  })
  .strict();
export type CreateConversationInput = z.infer<typeof createConversation>;

export const startConversationInput = z
  .strictObject({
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
    backend: z.string().max(180),
    model: z.string().min(1).max(300).nullable(),
    effort: z.string().min(1).max(100).nullable(),
    permission: z.string().min(1).max(180).nullable(),
    expectedRevision: z.number(),
    expectedAgentRevision: z.number().int().nonnegative(),
  })
  .partial()
  .strict();
