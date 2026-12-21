import { createHash, randomBytes } from "node:crypto";
import type { Credentials } from "../storage/credentials.ts";
import { ensure, Problem } from "../storage/index.ts";
import { publicUrl } from "./web.ts";

const PROTOCOL_VERSION = "2025-06-18";
const EARLY_REFRESH_MS = 60_000;
const PENDING_TTL_MS = 10 * 60_000;

export type OAuthManualConfig = {
  clientId?: string;
  clientSecret?: string;
  scope?: string;
};

export type OAuthRecord = {
  accessToken: string;
  refreshToken?: string;
  expiresAt?: number;
  tokenEndpoint: string;
  clientId: string;
  clientSecret?: string;
  resource: string;
  scope?: string;
};

export type OAuthStatus = {
  connected: boolean;
  expiresAt?: number;
  hasRefresh: boolean;
};

type PendingFlow = {
  connectorId: string;
  codeVerifier: string;
  redirectUri: string;
  tokenEndpoint: string;
  clientId: string;
  clientSecret?: string;
  resource: string;
  scope?: string;
  expiresAt: number;
};

function oauthKey(id: string) {
  return `mcp_oauth:${id}`;
}

const loopbackHosts = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

function requireHttpUrl(raw: unknown, label: string, allowLoopback = false): string {
  const clean = String(raw ?? "").trim();
  let parsed: URL;
  try {
    parsed = new URL(clean);
  } catch {
    throw new Problem(`无效的 ${label}`, 400);
  }
  ensure(
    (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      !!parsed.host,
    `${label} 必须使用 http:// 或 https://`,
    400,
  );
  if (allowLoopback && loopbackHosts.has(parsed.hostname.toLowerCase()))
    return parsed.toString();
  return publicUrl(parsed.toString()).toString();
}

function canonicalResource(serverUrl: string): string {
  const u = new URL(serverUrl);
  u.hash = "";
  return u.toString();
}

function parseWwwAuthenticate(header: string): Record<string, string> {
  const out: Record<string, string> = {};
  const rest = header.toLowerCase().startsWith("bearer ")
    ? header.slice(7)
    : header;
  let part = "";
  let quoted = false;
  const parts: string[] = [];
  for (const ch of rest) {
    if (ch === '"') quoted = !quoted;
    if (ch === "," && !quoted) {
      parts.push(part);
      part = "";
    } else {
      part += ch;
    }
  }
  if (part.trim()) parts.push(part);
  for (const item of parts) {
    const idx = item.indexOf("=");
    if (idx <= 0) continue;
    const k = item.slice(0, idx).trim().toLowerCase();
    const v = item.slice(idx + 1).trim().replace(/^"|"$/g, "");
    if (k && v) out[k] = v;
  }
  return out;
}

async function fetchJson(
  url: string,
  init?: RequestInit,
  allowLoopback = false,
): Promise<any> {
  const res = await fetch(requireHttpUrl(url, "OAuth 地址", allowLoopback), {
    ...init,
    redirect: "error",
    headers: {
      Accept: "application/json",
      "MCP-Protocol-Version": PROTOCOL_VERSION,
      "User-Agent": "suo",
      ...(init?.headers ?? {}),
    },
    signal: AbortSignal.timeout(15_000),
  });
  const text = await res.text();
  if (!res.ok) {
    let reason = text.trim().slice(0, 200) || res.statusText;
    try {
      const json = JSON.parse(text);
      reason = json.error_description || json.error || reason;
    } catch {}
    throw new Problem(`OAuth 请求失败（HTTP ${res.status}）：${reason}`, 502);
  }
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    throw new Problem(`OAuth 端点未返回有效的 JSON：${url}`, 502);
  }
}

async function tryFetchJson(url: string): Promise<any | undefined> {
  try {
    return await fetchJson(url);
  } catch {
    return undefined;
  }
}

function wellKnownUrls(issuer: string, suffix: string): string[] {
  const u = new URL(issuer);
  const path = u.pathname.replace(/\/+$/, "");
  const urls: string[] = [];
  if (path && path !== "/") {
    urls.push(`${u.origin}/.well-known/${suffix}${path}`);
  }
  urls.push(`${u.origin}/.well-known/${suffix}`);
  if (path && path !== "/") {
    urls.push(`${u.origin}${path}/.well-known/${suffix}`);
  }
  return urls;
}

async function discoverMetadata(serverUrl: string) {
  const probe = await fetch(requireHttpUrl(serverUrl, "MCP 地址"), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": PROTOCOL_VERSION,
      "User-Agent": "suo",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: "suo", version: "0.2.0" },
      },
    }),
    signal: AbortSignal.timeout(15_000),
  });
  await probe.body?.cancel().catch(() => {});
  const challenge =
    probe.status === 401
      ? parseWwwAuthenticate(probe.headers.get("www-authenticate") ?? "")
      : {};

  // Step 1: Protected Resource Metadata (RFC 9728)
  let resourceMeta: any;
  if (challenge.resource_metadata) {
    resourceMeta = await tryFetchJson(challenge.resource_metadata);
  }
  if (!resourceMeta) {
    for (const candidate of wellKnownUrls(
      serverUrl,
      "oauth-protected-resource",
    )) {
      resourceMeta = await tryFetchJson(candidate);
      if (resourceMeta) break;
    }
  }

  const resource =
    typeof resourceMeta?.resource === "string" && resourceMeta.resource.trim()
      ? resourceMeta.resource.trim()
      : canonicalResource(serverUrl);
  const authServer =
    Array.isArray(resourceMeta?.authorization_servers) &&
    typeof resourceMeta.authorization_servers[0] === "string"
      ? resourceMeta.authorization_servers[0]
      : new URL(serverUrl).origin;

  // Step 2: Authorization Server Metadata (RFC 8414 / OIDC)
  let asMeta: any;
  for (const suffix of ["oauth-authorization-server", "openid-configuration"]) {
    for (const candidate of wellKnownUrls(authServer, suffix)) {
      asMeta = await tryFetchJson(candidate);
      if (asMeta?.authorization_endpoint && asMeta?.token_endpoint) break;
      asMeta = undefined;
    }
    if (asMeta) break;
  }
  ensure(
    asMeta?.authorization_endpoint && asMeta?.token_endpoint,
    "未能发现此 MCP 服务的 OAuth 授权端点",
    400,
  );

  const scope =
    challenge.scope ||
    (Array.isArray(resourceMeta?.scopes_supported)
      ? resourceMeta.scopes_supported.join(" ")
      : undefined);

  return {
    resource,
    scope,
    authorizationEndpoint: requireHttpUrl(
      asMeta.authorization_endpoint,
      "authorization_endpoint",
    ),
    tokenEndpoint: requireHttpUrl(asMeta.token_endpoint, "token_endpoint"),
    registrationEndpoint: asMeta.registration_endpoint
      ? requireHttpUrl(asMeta.registration_endpoint, "registration_endpoint")
      : undefined,
  };
}

async function registerClient(
  registrationEndpoint: string,
  redirectUri: string,
) {
  const data = await fetchJson(registrationEndpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_name: "Suo",
      redirect_uris: [redirectUri],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    }),
  });
  ensure(
    typeof data.client_id === "string" && data.client_id.trim(),
    "OAuth 动态客户端注册未返回 client_id",
    502,
  );
  return {
    clientId: data.client_id.trim(),
    clientSecret:
      typeof data.client_secret === "string" && data.client_secret.trim()
        ? data.client_secret.trim()
        : undefined,
  };
}

export class McpOAuth {
  readonly #credentials: Credentials;
  readonly #pending = new Map<string, PendingFlow>();
  readonly #refreshing = new Map<string, Promise<string | undefined>>();

  constructor(credentials: Credentials) {
    this.#credentials = credentials;
  }

  read(connectorId: string): OAuthRecord | undefined {
    const raw = this.#credentials.get(oauthKey(connectorId));
    if (!raw) return undefined;
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed.accessToken === "string") return parsed;
    } catch {}
    return undefined;
  }

  save(connectorId: string, record: OAuthRecord) {
    this.#credentials.set(oauthKey(connectorId), JSON.stringify(record));
  }

  clear(connectorId: string) {
    this.#credentials.set(oauthKey(connectorId), "");
  }

  status(connectorId: string): OAuthStatus {
    const rec = this.read(connectorId);
    if (!rec) return { connected: false, hasRefresh: false };
    const expired =
      typeof rec.expiresAt === "number" && Date.now() >= rec.expiresAt;
    return {
      connected: !expired || !!rec.refreshToken,
      expiresAt: rec.expiresAt,
      hasRefresh: !!rec.refreshToken,
    };
  }

  async start(
    connectorId: string,
    serverUrl: string,
    redirectUri: string,
    manual?: OAuthManualConfig,
  ) {
    this.#prunePending();
    const meta = await discoverMetadata(serverUrl);
    let clientId = manual?.clientId?.trim() || "";
    let clientSecret = manual?.clientSecret?.trim();
    if (!clientId) {
      ensure(
        meta.registrationEndpoint,
        "此 OAuth 服务不支持动态客户端注册，请在连接配置中填写 Client ID",
        400,
      );
      const registered = await registerClient(
        meta.registrationEndpoint,
        redirectUri,
      );
      clientId = registered.clientId;
      clientSecret = registered.clientSecret;
    }

    const codeVerifier = randomBytes(32).toString("base64url");
    const codeChallenge = createHash("sha256")
      .update(codeVerifier)
      .digest("base64url");
    const state = randomBytes(24).toString("base64url");
    const scope = manual?.scope?.trim() || meta.scope;

    this.#pending.set(state, {
      connectorId,
      codeVerifier,
      redirectUri,
      tokenEndpoint: meta.tokenEndpoint,
      clientId,
      clientSecret,
      resource: meta.resource,
      scope,
      expiresAt: Date.now() + PENDING_TTL_MS,
    });

    const authUrl = new URL(meta.authorizationEndpoint);
    authUrl.searchParams.set("response_type", "code");
    authUrl.searchParams.set("client_id", clientId);
    authUrl.searchParams.set("redirect_uri", redirectUri);
    authUrl.searchParams.set("code_challenge", codeChallenge);
    authUrl.searchParams.set("code_challenge_method", "S256");
    authUrl.searchParams.set("state", state);
    authUrl.searchParams.set("resource", meta.resource);
    if (scope) authUrl.searchParams.set("scope", scope);

    return { authUrl: authUrl.toString(), state };
  }

  async complete(state: string, code: string) {
    this.#prunePending();
    const flow = this.#pending.get(state);
    this.#pending.delete(state);
    ensure(flow && flow.expiresAt > Date.now(), "授权会话已过期，请重新发起授权", 400);

    const form = new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: flow.redirectUri,
      client_id: flow.clientId,
      code_verifier: flow.codeVerifier,
      resource: flow.resource,
    });
    if (flow.clientSecret) form.set("client_secret", flow.clientSecret);

    const token = await fetchJson(flow.tokenEndpoint, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form.toString(),
    });
    ensure(
      typeof token.access_token === "string" && token.access_token.trim(),
      "OAuth 令牌端点未返回 access_token",
      502,
    );

    const expiresAt =
      typeof token.expires_in === "number" && token.expires_in > 0
        ? Date.now() + token.expires_in * 1000
        : undefined;

    this.save(flow.connectorId, {
      accessToken: token.access_token.trim(),
      refreshToken:
        typeof token.refresh_token === "string" && token.refresh_token.trim()
          ? token.refresh_token.trim()
          : undefined,
      expiresAt,
      tokenEndpoint: flow.tokenEndpoint,
      clientId: flow.clientId,
      clientSecret: flow.clientSecret,
      resource: flow.resource,
      scope: flow.scope,
    });
    return { connectorId: flow.connectorId };
  }

  async accessToken(
    connectorId: string,
    forceRefresh = false,
  ): Promise<string | undefined> {
    const rec = this.read(connectorId);
    if (!rec) return undefined;
    const needsRefresh =
      forceRefresh ||
      (typeof rec.expiresAt === "number" &&
        Date.now() + EARLY_REFRESH_MS >= rec.expiresAt);
    if (!needsRefresh) return rec.accessToken;
    if (!rec.refreshToken) {
      if (
        typeof rec.expiresAt === "number" &&
        Date.now() >= rec.expiresAt
      ) {
        return undefined;
      }
      return forceRefresh ? undefined : rec.accessToken;
    }

    const active = this.#refreshing.get(connectorId);
    if (active) return active;

    const work = this.#doRefresh(connectorId, rec).finally(() => {
      this.#refreshing.delete(connectorId);
    });
    this.#refreshing.set(connectorId, work);
    return work;
  }

  async #doRefresh(
    connectorId: string,
    rec: OAuthRecord,
  ): Promise<string | undefined> {
    const form = new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: rec.refreshToken!,
      client_id: rec.clientId,
      resource: rec.resource,
    });
    if (rec.clientSecret) form.set("client_secret", rec.clientSecret);
    if (rec.scope) form.set("scope", rec.scope);
    try {
      const token = await fetchJson(rec.tokenEndpoint, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: form.toString(),
      });
      if (typeof token.access_token !== "string" || !token.access_token.trim()) {
        return undefined;
      }
      const next: OAuthRecord = {
        ...rec,
        accessToken: token.access_token.trim(),
        refreshToken:
          typeof token.refresh_token === "string" && token.refresh_token.trim()
            ? token.refresh_token.trim()
            : rec.refreshToken,
        expiresAt:
          typeof token.expires_in === "number" && token.expires_in > 0
            ? Date.now() + token.expires_in * 1000
            : rec.expiresAt,
      };
      this.save(connectorId, next);
      return next.accessToken;
    } catch {
      return undefined;
    }
  }

  #prunePending() {
    const now = Date.now();
    for (const [k, v] of this.#pending) {
      if (v.expiresAt <= now) this.#pending.delete(k);
    }
  }
}
