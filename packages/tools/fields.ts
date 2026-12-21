import { z } from "zod";

export const readOffset = (max?: number) => {
  const base = z.number().int().nonnegative();
  const field = (max === undefined ? base : base.max(max))
    .default(0)
    .describe("Read offset");
  return field;
};

export const includeArchive = z.boolean().default(true).describe("Include archived");

export const filePath = z
  .string()
  .min(1)
  .max(1000)
  .describe("File path (relative to workspace, absolute, or ~/...)");

export const fileHash = z
  .string()
  .regex(/^[a-f0-9]{64}$/)
  .describe("Hash from read; needed to overwrite or edit");
