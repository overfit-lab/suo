import { z } from "zod";
import { bodySchema, keySchema, scopes } from "./files.ts";
import { includeArchive, readOffset } from "../tools/fields.ts";

export const priority = {
  scoped: 4,
  project: 3,
  private: 2,
  conversation: 1,
} as const;

export const memoryInput = {
  title: bodySchema,
  key: keySchema.optional(),
  scope: scopes.optional(),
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

export const clock = () => Date.now() / 1000;
