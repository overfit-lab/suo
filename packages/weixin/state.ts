import type { Store } from "../storage/index.ts";
import {
  normalizeWeixinAllowedUsers,
  weixinConfigInput,
} from "../contracts/weixin.ts";
import { WEIXIN_API_BASE, type WeixinCredentials } from "./ilink.ts";

const CREDENTIAL_TOKEN_KEY = "channel.weixin.botToken";
const CURSOR_ITEM_ID = "weixin_cursor";
const CONTEXT_TOKENS_ITEM_ID = "weixin_context_tokens";
const RECENT_TEXTS_ITEM_ID = "weixin_recent_texts";
const RECENT_TEXTS_LIMIT = 1000;

const settingKeys = {
  enabled: "weixin.enabled",
  botId: "weixin.botId",
  userId: "weixin.userId",
  baseUrl: "weixin.baseUrl",
  allowedUsers: "weixin.allowedUsers",
} as const;

export interface WeixinCredentialsStore {
  get(key: string): string | undefined;
  set(key: string, value: string): void;
}

export interface WeixinStoredConfig {
  enabled: boolean;
  credentials?: WeixinCredentials;
  allowedUsers: string[];
}

function parseAllowedUsers(raw?: string): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return normalizeWeixinAllowedUsers(
      parsed.filter((item): item is string => typeof item === "string"),
    );
  } catch {
    return [];
  }
}

export function readWeixinConfig(
  s: Store,
  credentials: WeixinCredentialsStore,
): WeixinStoredConfig {
  const prefs = s.prefs();
  const botToken = (credentials.get(CREDENTIAL_TOKEN_KEY) || "").trim();
  const botId = (prefs[settingKeys.botId] || "").trim();
  const userId = (prefs[settingKeys.userId] || "").trim();
  const baseUrl = (prefs[settingKeys.baseUrl] || WEIXIN_API_BASE).trim();
  return {
    enabled: prefs[settingKeys.enabled] === "on",
    credentials: botToken
      ? { botToken, botId, userId, baseUrl: baseUrl || WEIXIN_API_BASE }
      : undefined,
    allowedUsers: parseAllowedUsers(prefs[settingKeys.allowedUsers]),
  };
}

export function saveWeixinConfig(
  s: Store,
  credentials: WeixinCredentialsStore,
  input: unknown,
): WeixinStoredConfig {
  const body = weixinConfigInput.parse(input);
  return s.tx(() => {
    const current = readWeixinConfig(s, credentials);
    const nextEnabled = body.enabled ?? current.enabled;
    const prefs = {
      ...s.prefs(),
      [settingKeys.enabled]: nextEnabled ? "on" : "off",
      ...(body.allowedUsers === undefined
        ? {}
        : {
            [settingKeys.allowedUsers]: JSON.stringify(
              normalizeWeixinAllowedUsers(body.allowedUsers),
            ),
          }),
    };
    s.patch("preferences", { values: prefs });
    return readWeixinConfig(s, credentials);
  });
}

export function saveWeixinCredentials(
  s: Store,
  credentials: WeixinCredentialsStore,
  creds: WeixinCredentials,
): WeixinStoredConfig {
  credentials.set(CREDENTIAL_TOKEN_KEY, creds.botToken.trim());
  return s.tx(() => {
    const current = readWeixinConfig(s, credentials);
    const nextAllowed = creds.userId
      ? normalizeWeixinAllowedUsers([...current.allowedUsers, creds.userId])
      : current.allowedUsers;
    const prefs = {
      ...s.prefs(),
      [settingKeys.enabled]: "on",
      [settingKeys.botId]: creds.botId,
      [settingKeys.userId]: creds.userId,
      [settingKeys.baseUrl]: creds.baseUrl || WEIXIN_API_BASE,
      [settingKeys.allowedUsers]: JSON.stringify(nextAllowed),
    };
    s.patch("preferences", { values: prefs });
    return readWeixinConfig(s, credentials);
  });
}

export function clearWeixinCredentials(
  s: Store,
  credentials: WeixinCredentialsStore,
): void {
  credentials.set(CREDENTIAL_TOKEN_KEY, "");
  s.tx(() => {
    const prefs = {
      ...s.prefs(),
      [settingKeys.enabled]: "off",
      [settingKeys.botId]: "",
      [settingKeys.userId]: "",
      [settingKeys.baseUrl]: "",
    };
    s.patch("preferences", { values: prefs });
    s.put("weixinState", { cursor: "" }, CURSOR_ITEM_ID);
    s.put("weixinState", { tokens: {} }, CONTEXT_TOKENS_ITEM_ID);
  });
}

export function loadWeixinCursor(s: Store): string {
  const row = s.get(CURSOR_ITEM_ID);
  return typeof row?.cursor === "string" ? row.cursor : "";
}

export function saveWeixinCursor(s: Store, cursor: string): void {
  s.put("weixinState", { cursor }, CURSOR_ITEM_ID);
}

export function loadWeixinContextTokens(s: Store): Map<string, string> {
  const row = s.get(CONTEXT_TOKENS_ITEM_ID);
  const out = new Map<string, string>();
  const raw = row?.tokens;
  if (raw && typeof raw === "object") {
    for (const [userId, token] of Object.entries(
      raw as Record<string, unknown>,
    )) {
      if (typeof token === "string" && token) out.set(userId, token);
    }
  }
  return out;
}

export function saveWeixinContextTokens(
  s: Store,
  tokens: Map<string, string>,
): void {
  s.put(
    "weixinState",
    { tokens: Object.fromEntries(tokens) },
    CONTEXT_TOKENS_ITEM_ID,
  );
}

export class WeixinRecentTexts {
  private map = new Map<string, string>();
  private s: Store;

  constructor(s: Store) {
    this.s = s;
    const row = s.get(RECENT_TEXTS_ITEM_ID);
    if (Array.isArray(row?.entries)) {
      for (const entry of row.entries) {
        if (
          Array.isArray(entry) &&
          typeof entry[0] === "string" &&
          typeof entry[1] === "string"
        ) {
          this.map.set(entry[0], entry[1]);
        }
      }
      this.trim();
    }
  }

  remember(ids: string[], text: string): void {
    const clean = text.trim();
    if (!clean || !ids.length) return;
    for (const id of ids) {
      this.map.delete(id);
      this.map.set(id, clean);
    }
    this.trim();
    this.s.put("weixinState", { entries: [...this.map] }, RECENT_TEXTS_ITEM_ID);
  }

  lookup(ids: string[]): string | undefined {
    for (const id of ids) {
      const found = this.map.get(id);
      if (found) return found;
    }
    return undefined;
  }

  private trim(): void {
    while (this.map.size > RECENT_TEXTS_LIMIT) {
      const oldest = this.map.keys().next().value;
      if (oldest === undefined) break;
      this.map.delete(oldest);
    }
  }
}
