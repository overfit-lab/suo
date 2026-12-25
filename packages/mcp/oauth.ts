import { createHash, randomBytes } from "node:crypto";
import type { Credentials } from "../storage/credentials.ts";
import { ensure } from "../storage/index.ts";
import {
  discoverMetadata,
  fetchJson,
  isLoopbackUrl,
  oauthKey,
  registerClient,
} from "./oauthProtocol.ts";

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
    } catch {
      // Malformed stored OAuth payload is treated as disconnected.
    }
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

    const token = await fetchJson(
      flow.tokenEndpoint,
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: form.toString(),
      },
      isLoopbackUrl(flow.tokenEndpoint),
    );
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
      const token = await fetchJson(
        rec.tokenEndpoint,
        {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: form.toString(),
        },
        isLoopbackUrl(rec.tokenEndpoint),
      );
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
