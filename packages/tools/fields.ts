import { z } from "zod";

export const filePath = z
  .string()
  .min(1)
  .max(1000)
  .describe("File path (relative to workspace, absolute, or ~/...)");
