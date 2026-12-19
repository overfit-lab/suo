import { z } from "zod";
import { ensure, type Store } from "../../packages/storage/index.ts";
import {
  QQ_ALLOWED_USERS_LIMIT,
  QQ_OPENID_MAX_LENGTH,
  QQ_OPENID_PATTERN,
  normalizeQqAllowedUsers,
  qqAllowedUsersError,
} from "../../packages/contracts/qq.ts";
import type { QqStoredConfig } from "./qq-types.ts";

export const QQ_APP_ID_ENV = "QQBOT_APP_ID";
export const QQ_APP_SECRET_ENV = "QQBOT_APP_SECRET";
export const QQ_ALLOWED_USERS_ENV = "QQBOT_ALLOWED_USER_IDS";
export const QQ_CREDENTIAL_KEY = "channel.qq.appSecret";

const settingKeys = {
  enabled: "qq.enabled",
  appId: "qq.appId",
  sandbox: "qq.sandbox",
  allowedUsers: "qq.allowedUsers",
} as const;

export interface CredentialsLike {
  get(key: string): string | undefined;
  set(key: string, value: string): void;
}

function sanitizeAllowedUsers(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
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

function storedAllowedUsers(raw?: string): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return sanitizeAllowedUsers(
      parsed.filter((item): item is string => typeof item === "string"),
    );
  } catch {
    return [];
  }
}

function environmentAllowedUsers(raw?: string): string[] {
  if (!raw) return [];
  return sanitizeAllowedUsers(raw.split(","));
}

const allowedUsersInput = z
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
    allowedUsers: allowedUsersInput,
  })
  .strict();

export function readQqConfig(
  s: Store,
  credentials: CredentialsLike,
): QqStoredConfig {
  const prefs = s.prefs();
  const local = credentials.get(QQ_CREDENTIAL_KEY) || "";
  const environment = process.env[QQ_APP_SECRET_ENV] || "";
  const appId = (
    prefs[settingKeys.appId] ||
    process.env[QQ_APP_ID_ENV] ||
    ""
  ).trim();
  // Clearing the last account must revoke access even with an environment default.
  const savedUsers = prefs[settingKeys.allowedUsers];
  const allowedUsers =
    savedUsers === undefined
      ? environmentAllowedUsers(process.env[QQ_ALLOWED_USERS_ENV])
      : storedAllowedUsers(savedUsers);
  return {
    enabled: prefs[settingKeys.enabled] === "on",
    appId,
    appSecret: local || environment,
    sandbox: prefs[settingKeys.sandbox] === "on",
    allowedUsers,
    allowedUsersSource: !allowedUsers.length
      ? "none"
      : savedUsers === undefined
        ? "environment"
        : "local",
    secretSource: local ? "local" : environment ? "environment" : "none",
  };
}

export function saveQqConfig(
  s: Store,
  credentials: CredentialsLike,
  input: unknown,
) {
  const body = qqConfigInput.parse(input);
  const current = readQqConfig(s, credentials);
  const appSecret =
    body.appSecret !== undefined ? body.appSecret.trim() : current.appSecret;
  const next = {
    enabled: body.enabled ?? current.enabled,
    appId: body.appId ?? current.appId,
    sandbox: body.sandbox ?? current.sandbox,
  };
  if (next.enabled) {
    ensure(next.appId, "请填写 AppID");
    ensure(appSecret, "请填写 AppSecret");
  }
  if (body.appSecret !== undefined)
    credentials.set(QQ_CREDENTIAL_KEY, body.appSecret.trim());
  s.patch("preferences", {
    values: {
      ...s.prefs(),
      [settingKeys.enabled]: next.enabled ? "on" : "off",
      [settingKeys.appId]: next.appId,
      [settingKeys.sandbox]: next.sandbox ? "on" : "off",
      ...(body.allowedUsers === undefined
        ? {}
        : {
            [settingKeys.allowedUsers]: JSON.stringify(
              normalizeQqAllowedUsers(body.allowedUsers),
            ),
          }),
    },
  });
  return readQqConfig(s, credentials);
}
