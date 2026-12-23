import { z } from "zod";
import type { ChannelStatusBase } from "./channels.ts";

export const QQ_OPENID_MAX_LENGTH = 128;
export const QQ_OPENID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
export const QQ_ALLOWED_USERS_LIMIT = 200;

export interface QqUnauthorizedOpenid {
  openid: string;
  receivedAt: number;
}

export function qqAllowedUsersError(entries: readonly string[]): string | null {
  if (entries.length > QQ_ALLOWED_USERS_LIMIT)
    return `最多添加 ${QQ_ALLOWED_USERS_LIMIT} 个 openid`;
  const seen = new Set<string>();
  for (const raw of entries) {
    const entry = raw.trim();
    if (!entry) return "openid 不能为空";
    if (entry.length > QQ_OPENID_MAX_LENGTH || !QQ_OPENID_PATTERN.test(entry))
      return "openid 格式无效";
    if (seen.has(entry)) return `openid 重复：${entry}`;
    seen.add(entry);
  }
  return null;
}

export function normalizeQqAllowedUsers(entries: readonly string[]): string[] {
  const error = qqAllowedUsersError(entries);
  if (error) throw new Error(error);
  return entries.map((entry) => entry.trim());
}

/** Trim, drop invalid/duplicate entries and keep configured order. */
export function sanitizeQqAllowedUsers(
  entries: readonly string[],
): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of entries) {
    const entry = value.trim();
    if (
      !entry ||
      entry.length > QQ_OPENID_MAX_LENGTH ||
      !QQ_OPENID_PATTERN.test(entry) ||
      seen.has(entry)
    )
      continue;
    seen.add(entry);
    result.push(entry);
    if (result.length >= QQ_ALLOWED_USERS_LIMIT) break;
  }
  return result;
}

const qqAllowedUsersInput = z
  .array(z.string().trim().max(QQ_OPENID_MAX_LENGTH))
  .superRefine((list, ctx) => {
    const error = qqAllowedUsersError(list);
    if (error) ctx.addIssue({ code: "custom", message: error });
  })
  .optional();

export const qqConfigInput = z
  .object({
    enabled: z.boolean().optional(),
    appId: z
      .string()
      .trim()
      .max(64)
      .regex(/^[A-Za-z0-9_-]*$/, "AppID 格式无效")
      .optional(),
    appSecret: z.string().max(512).optional(),
    sandbox: z.boolean().optional(),
    allowedUsers: qqAllowedUsersInput,
  })
  .strict();

export type QqConfigInput = z.infer<typeof qqConfigInput>;

export interface QqChannelStatus extends ChannelStatusBase {
  appId: string;
  sandbox: boolean;
  allowedUsers: string[];
  allowedUsersSource: "local" | "environment" | "none";
  unauthorizedOpenids: QqUnauthorizedOpenid[];
  secretSource: "local" | "environment" | "none";
}

export function addQqAllowedUser(
  users: readonly string[],
  raw: string,
): { users: string[]; error?: string } {
  const entry = raw.trim();
  if (!entry) return { users: [...users], error: "openid 不能为空" };
  const next = [...users, entry];
  const error = qqAllowedUsersError(next);
  if (error) return { users: [...users], error };
  return { users: next };
}

export function removeQqAllowedUser(
  users: readonly string[],
  index: number,
): string[] {
  return users.filter((_, position) => position !== index);
}
