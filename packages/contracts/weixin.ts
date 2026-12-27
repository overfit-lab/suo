import { z } from "zod";
import type { ChannelStatusBase } from "./channels.ts";

export const WEIXIN_USER_ID_MAX_LENGTH = 128;
export const WEIXIN_ALLOWED_USERS_MAX = 50;

export interface WeixinUnauthorizedUser {
  userId: string;
  lastSeen: number;
}

export type WeixinLoginState =
  | "idle"
  | "waiting"
  | "scanned"
  | "confirmed"
  | "expired"
  | "error";

export interface WeixinLoginStatus {
  state: WeixinLoginState;
  qrDataUrl?: string;
  qrUrl?: string;
  error?: string;
}

export interface WeixinChannelStatus extends ChannelStatusBase {
  botId?: string;
  userId?: string;
  baseUrl?: string;
  tokenStale?: boolean;
  allowedUsers: string[];
  unauthorizedUsers: WeixinUnauthorizedUser[];
  login: WeixinLoginStatus;
}

export const weixinUserIdInput = z
  .string()
  .trim()
  .min(1, "请填写微信用户 ID")
  .max(WEIXIN_USER_ID_MAX_LENGTH, "微信用户 ID 过长")
  .regex(/^\S+$/, "微信用户 ID 不能包含空白字符");

export const weixinConfigInput = z
  .object({
    enabled: z.boolean().optional(),
    allowedUsers: z
      .array(weixinUserIdInput)
      .max(WEIXIN_ALLOWED_USERS_MAX, "允许的微信账号数量过多")
      .optional(),
  })
  .strict();

export function normalizeWeixinAllowedUsers(values: readonly string[]) {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    const id = raw.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

export function addWeixinAllowedUser(
  values: readonly string[],
  raw: string,
): string[] {
  return normalizeWeixinAllowedUsers([...values, raw]);
}

export function removeWeixinAllowedUser(
  values: readonly string[],
  index: number,
): string[] {
  return values.filter((_, i) => i !== index);
}
