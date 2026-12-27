import { z } from "zod";

export const memoryEntryChars = 2000;

export const memoryScopes = z
  .enum(["private", "project", "conversation", "scoped"])
  .describe("conversation, project, private or scoped");

export const memoryKeySchema = z
  .string()
  .trim()
  .min(1)
  .max(160)
  .regex(/^[^\p{C}:]+$/u);

export const memoryContentSchema = z
  .string()
  .trim()
  .min(1)
  .refine(
    (text) => Array.from(text).length <= memoryEntryChars,
    `Memory must be at most ${memoryEntryChars} characters`,
  );

export const readOffset = (max?: number) => {
  const base = z.number().int().nonnegative();
  const field = (max === undefined ? base : base.max(max))
    .default(0)
    .describe("Read offset");
  return field;
};

export const includeArchive = z
  .boolean()
  .default(true)
  .describe("Include archived");

export const memoryInput = {
  content: memoryContentSchema.describe(
    `Memory body in Markdown (up to ${memoryEntryChars} chars); keep simple facts concise or use structured multi-line Markdown when details warrant it`,
  ),
  key: memoryKeySchema
    .optional()
    .describe("Optional short unique name for lookup and updates"),
  scope: memoryScopes.optional(),
  expiresAt: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .optional()
    .describe(
      "Optional ISO 8601 expiration date or timestamp for temporary memories",
    ),
};

export const queryInput = {
  query: z
    .string()
    .trim()
    .max(500)
    .default("")
    .describe("Keywords; empty lists index"),
  includeArchive,
  offset: readOffset(),
  limit: z.number().int().min(1).max(100).default(20),
};

export const memoryStatus = z.enum(["confirmed", "proposed", "archived"]);
export type MemoryStatus = z.infer<typeof memoryStatus>;
export type MemoryScope = z.infer<typeof memoryScopes>;
export type MemoryTier = "archived" | "scoped" | "pinned" | "hot" | "cold";

export interface MemoryItem {
  id: string;
  kind: "memory";
  conversationId: string;
  key: string;
  name?: string;
  address: string;
  scope: MemoryScope;
  project?: string;
  conversation: string;
  status: MemoryStatus;
  pinned: boolean;
  tier: MemoryTier;
  recallCount: number;
  revision: number;
  updated: number;
  created: number;
  content: string;
  pendingContent?: string;
  originSentAt?: number;
  originTimezone?: string;
  expiresAt?: number;
  source?: string;
  provenance?: "own" | "peer" | "owner_verified";
}

export const memoryQueryInput = {
  ...queryInput,
  status: memoryStatus.optional(),
};

export const memoryPageSchema = z.object(memoryQueryInput);
export const memoryRecallSchema = z.object(queryInput);
export const memoryAddSchema = z.object(memoryInput);

const hotBudget = 2000;
export const memoryHotLimits = {
  budget: hotBudget,
  pinnedCap: hotBudget,
  indexBudget: 1000,
  noticeLimit: 8,
  recallBoostMs: 6 * 3600_000,
  maxRecallBoost: 20,
} as const;
