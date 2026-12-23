import type { Store } from "../../packages/storage/index.ts";
import { ensure } from "../../packages/storage/index.ts";
import {
  normalizeQqAllowedUsers,
  qqConfigInput,
  sanitizeQqAllowedUsers,
} from "../../packages/contracts/qq.ts";
import type { QqStoredConfig } from "./qq-types.ts";

export const QQ_APP_ID_ENV = "QQBOT_APP_ID";
export const QQ_APP_SECRET_ENV = "QQBOT_APP_SECRET";
export const QQ_ALLOWED_USERS_ENV = "QQBOT_ALLOWED_USER_IDS";
const QQ_CREDENTIAL_KEY = "channel.qq.appSecret";

const settingKeys = {
  enabled: "qq.enabled",
  appId: "qq.appId",
  sandbox: "qq.sandbox",
  allowedUsers: "qq.allowedUsers",
} as const;

interface CredentialsLike {
  get(key: string): string | undefined;
  set(key: string, value: string): void;
}

function storedAllowedUsers(raw?: string): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return sanitizeQqAllowedUsers(
      parsed.filter((item): item is string => typeof item === "string"),
    );
  } catch {
    return [];
  }
}

function environmentAllowedUsers(raw?: string): string[] {
  if (!raw) return [];
  return sanitizeQqAllowedUsers(raw.split(","));
}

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
  const previousSecret = credentials.get(QQ_CREDENTIAL_KEY);
  try {
    return s.tx(() => {
      const current = readQqConfig(s, credentials);
      const appSecret =
        body.appSecret !== undefined
          ? body.appSecret.trim()
          : current.appSecret;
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
      const prefs = {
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
      };
      s.patch("preferences", { values: prefs });
      return readQqConfig(s, credentials);
    });
  } catch (error) {
    if (body.appSecret !== undefined) {
      try {
        credentials.set(QQ_CREDENTIAL_KEY, previousSecret ?? "");
      } catch {
        // Preserve the original failure if the credential rollback also fails.
      }
    }
    throw error;
  }
}
