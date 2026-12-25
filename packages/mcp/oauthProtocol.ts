import { ensure, Problem } from "../storage/index.ts";
import { publicUrl } from "../shared/net.ts";

const PROTOCOL_VERSION = "2025-06-18";

export function oauthKey(id: string) {
  return `mcp_oauth:${id}`;
}

const loopbackHosts = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);
export function isLoopbackUrl(raw: string) {
  try {
    return loopbackHosts.has(new URL(raw).hostname.toLowerCase());
  } catch {
    return false;
  }
}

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

export async function fetchJson(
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
    } catch {
      // Plain-text error responses keep the truncated response body.
    }
    throw new Problem(`OAuth 请求失败（HTTP ${res.status}）：${reason}`, 502);
  }
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    throw new Problem(`OAuth 端点未返回有效的 JSON：${url}`, 502);
  }
}

async function tryFetchJson(
  url: string,
  allowLoopback = false,
): Promise<any | undefined> {
  try {
    return await fetchJson(url, undefined, allowLoopback);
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

export async function discoverMetadata(serverUrl: string) {
  const loopback = isLoopbackUrl(serverUrl);
  const local = (url: string) => loopback && isLoopbackUrl(url);
  const probe = await fetch(requireHttpUrl(serverUrl, "MCP 地址", loopback), {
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
    resourceMeta = await tryFetchJson(
      challenge.resource_metadata,
      local(challenge.resource_metadata),
    );
  }
  if (!resourceMeta) {
    for (const candidate of wellKnownUrls(
      serverUrl,
      "oauth-protected-resource",
    )) {
      resourceMeta = await tryFetchJson(candidate, local(candidate));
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
      asMeta = await tryFetchJson(candidate, local(candidate));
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
      local(asMeta.authorization_endpoint),
    ),
    tokenEndpoint: requireHttpUrl(
      asMeta.token_endpoint,
      "token_endpoint",
      local(asMeta.token_endpoint),
    ),
    registrationEndpoint: asMeta.registration_endpoint
      ? requireHttpUrl(
          asMeta.registration_endpoint,
          "registration_endpoint",
          local(asMeta.registration_endpoint),
        )
      : undefined,
  };
}

export async function registerClient(
  registrationEndpoint: string,
  redirectUri: string,
) {
  const data = await fetchJson(
    registrationEndpoint,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_name: "Suo",
        redirect_uris: [redirectUri],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      }),
    },
    isLoopbackUrl(registrationEndpoint),
  );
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
