import type { z } from "zod";

export type Tool = {
  listed: boolean;
  external?: boolean;
  description: string;
  readonly parameters: ReturnType<typeof z.toJSONSchema<z.ZodObject>>;
  call: (input: unknown, cell?: AbortSignal) => Promise<any>;
};

export type Tools = Record<string, Tool>;
