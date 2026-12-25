import { z } from "zod";
import { Ajv } from "ajv";
import { Ajv2020 } from "ajv/dist/2020.js";
import type { Credentials } from "../storage/credentials.ts";
import { ensure } from "../storage/index.ts";

const envRecord = z.record(z.string().min(1).max(128), z.string().max(4096));
const headerRecord = z.record(z.string().min(1).max(128), z.string().max(4096));

function isLoopbackHost(h: string) {
  return h === "localhost" || h === "127.0.0.1" || h === "::1" || h === "[::1]";
}

const httpUrlSchema = z.url().refine((v) => {
  const url = new URL(v);
  const okProtocol =
    url.protocol === "https:" ||
    (url.protocol === "http:" && isLoopbackHost(url.hostname));
  return okProtocol && !url.username && !url.password;
}, "需要 HTTPS 地址或本机 HTTP 地址（不含内嵌账号密码）");

export const mcpConfigInput = z.discriminatedUnion("transport", [
  z.object({
    transport: z.literal("stdio"),
    command: z.string().trim().min(1),
    args: z.array(z.string()).max(40).default([]),
    cwd: z.string().trim().max(1000).optional(),
    env: envRecord.optional(),
  }),
  z.object({
    transport: z.literal("streamable-http"),
    url: httpUrlSchema,
    headers: headerRecord.optional(),
    oauth: z
      .object({
        enabled: z.boolean().optional(),
        clientId: z.string().trim().max(512).optional(),
        clientSecret: z.string().trim().max(4096).optional(),
        scope: z.string().trim().max(1024).optional(),
      })
      .optional(),
  }),
]);

export type McpConfigInput = z.infer<typeof mcpConfigInput>;

export type StoredConfig =
  | {
      transport: "stdio";
      command: string;
      args: string[];
      cwd?: string;
      envKeys?: string[];
    }
  | {
      transport: "streamable-http";
      url: string;
      headerKeys?: string[];
      oauth?: {
        enabled?: boolean;
        clientId?: string;
        hasClientSecret?: boolean;
        scope?: string;
      };
    };

export function readSecretMap(
  credentials: Credentials | undefined,
  key: string,
): Record<string, string> {
  const raw = credentials?.get(key);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return Object.fromEntries(
        Object.entries(parsed).filter(
          (entry): entry is [string, string] =>
            typeof entry[0] === "string" && typeof entry[1] === "string",
        ),
      );
    }
  } catch {
    return {};
  }
  return {};
}

export type CompiledValidator = ReturnType<Ajv["compile"]>;

export function compileSchemaValidator(schema: any): CompiledValidator {
  ensure(!schema.$async, "不支持异步参数校验");
  const Constructor = schema.$schema?.includes("2020-12") ? Ajv2020 : Ajv;
  const validator = new Constructor({
    strict: false,
    validateFormats: false,
    ownProperties: true,
  });
  return validator.compile(schema);
}
