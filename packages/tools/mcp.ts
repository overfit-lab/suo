import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { z } from "zod";
import { Ajv } from "ajv";
import { Ajv2020 } from "ajv/dist/2020.js";
import type { Credentials } from "../storage/credentials.ts";
import { digest, ensure, Problem, Store } from "../storage/index.ts";
import type { Item } from "../contracts/index.ts";
import { sanitize } from "../context/index.ts";
import { McpOAuth, type OAuthStatus } from "./mcpOauth.ts";

const envRecord = z.record(z.string().min(1).max(128), z.string().max(4096));
const headerRecord = z.record(z.string().min(1).max(128), z.string().max(4096));

function isLoopbackHost(hostname: string) {
  return (
    hostname === "localhost" ||
    hostname === "127.0.0.1" ||
    hostname === "::1" ||
    hostname === "[::1]"
  );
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

type StoredConfig =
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

function headersKey(id: string) {
  return `mcp_headers:${id}`;
}
function envKey(id: string) {
  return `mcp_env:${id}`;
}
function oauthClientKey(id: string) {
  return `mcp_oauth_client:${id}`;
}

function readSecretMap(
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
          ([k, v]) => typeof k === "string" && typeof v === "string",
        ),
      ) as Record<string, string>;
    }
  } catch {}
  return {};
}

function writeSecretMap(
  credentials: Credentials | undefined,
  key: string,
  map?: Record<string, string>,
) {
  if (!credentials) return;
  const entries = Object.entries(map ?? {}).filter(
    ([k, v]) => k.trim() && v.length > 0,
  );
  credentials.set(
    key,
    entries.length ? JSON.stringify(Object.fromEntries(entries)) : "",
  );
}

function validateTitle(title: string) {
  ensure(
    /^[a-zA-Z][a-zA-Z\d_-]{0,31}$/.test(title),
    "连接名称请使用英文字母开头，仅含字母、数字、连字符或下划线（最多 32 字符）",
  );
}

export class Connectors {
  store: Store;
  credentials?: Credentials;
  oauth?: McpOAuth;
  pool = new Map<string, Client>();

  constructor(store: Store, credentials?: Credentials) {
    this.store = store;
    this.credentials = credentials;
    if (credentials) this.oauth = new McpOAuth(credentials);
  }

  #storeConfig(
    id: string,
    parsed: McpConfigInput,
    preserve?: { headers?: Record<string, string>; env?: Record<string, string>; clientSecret?: string },
  ): StoredConfig {
    if (parsed.transport === "stdio") {
      const mergedEnv =
        parsed.env !== undefined ? parsed.env : (preserve?.env ?? {});
      writeSecretMap(this.credentials, envKey(id), mergedEnv);
      writeSecretMap(this.credentials, headersKey(id));
      this.credentials?.set(oauthClientKey(id), "");
      return {
        transport: "stdio",
        command: parsed.command,
        args: parsed.args,
        ...(parsed.cwd ? { cwd: parsed.cwd } : {}),
        ...(Object.keys(mergedEnv).length
          ? { envKeys: Object.keys(mergedEnv) }
          : {}),
      };
    }

    const mergedHeaders =
      parsed.headers !== undefined ? parsed.headers : (preserve?.headers ?? {});
    writeSecretMap(this.credentials, headersKey(id), mergedHeaders);
    writeSecretMap(this.credentials, envKey(id));

    const nextSecret =
      parsed.oauth?.clientSecret !== undefined
        ? parsed.oauth.clientSecret
        : preserve?.clientSecret;
    this.credentials?.set(oauthClientKey(id), nextSecret || "");

    const oauth = parsed.oauth
      ? {
          ...(parsed.oauth.enabled !== undefined
            ? { enabled: parsed.oauth.enabled }
            : {}),
          ...(parsed.oauth.clientId ? { clientId: parsed.oauth.clientId } : {}),
          ...(nextSecret ? { hasClientSecret: true } : {}),
          ...(parsed.oauth.scope ? { scope: parsed.oauth.scope } : {}),
        }
      : undefined;

    return {
      transport: "streamable-http",
      url: parsed.url,
      ...(Object.keys(mergedHeaders).length
        ? { headerKeys: Object.keys(mergedHeaders) }
        : {}),
      ...(oauth && Object.keys(oauth).length ? { oauth } : {}),
    };
  }

  add(title: string, config: unknown) {
    validateTitle(title);
    ensure(
      !this.store.all("connector").some((c) => c.title === title),
      "连接名称已被占用",
    );
    const parsed = mcpConfigInput.parse(config);
    const row = this.store.put("connector", {
      title,
      config: { transport: parsed.transport },
      enabled: false,
      tools: [],
      allowed: [],
    });
    const stored = this.#storeConfig(row.id, parsed);
    return this.store.patch(row.id, { config: stored });
  }

  async update(id: string, title: string, config: unknown) {
    const existing = this.store.need(id, "connector");
    validateTitle(title);
    ensure(
      !this.store.all("connector").some((c) => c.id !== id && c.title === title),
      "连接名称已被占用",
    );
    const parsed = mcpConfigInput.parse(config);
    const prevCfg = existing.config as StoredConfig;
    const endpointChanged =
      prevCfg.transport !== parsed.transport ||
      (parsed.transport === "streamable-http" &&
        prevCfg.transport === "streamable-http" &&
        prevCfg.url !== parsed.url) ||
      (parsed.transport === "stdio" &&
        prevCfg.transport === "stdio" &&
        (prevCfg.command !== parsed.command ||
          JSON.stringify(prevCfg.args) !== JSON.stringify(parsed.args)));

    await this.close(id);
    if (endpointChanged && parsed.transport === "streamable-http") {
      this.oauth?.clear(id);
    }

    const stored = this.#storeConfig(id, parsed, {
      headers: readSecretMap(this.credentials, headersKey(id)),
      env: readSecretMap(this.credentials, envKey(id)),
      clientSecret: this.credentials?.get(oauthClientKey(id)),
    });

    return this.store.patch(id, {
      title,
      config: stored,
      ...(endpointChanged ? { tools: [], allowed: [], enabled: false } : {}),
    });
  }

  async remove(id: string) {
    const existing = this.store.need(id, "connector");
    await this.close(id);
    this.oauth?.clear(id);
    writeSecretMap(this.credentials, headersKey(id));
    writeSecretMap(this.credentials, envKey(id));
    this.credentials?.set(oauthClientKey(id), "");
    this.store.del(id);
    return { id: existing.id, title: existing.title };
  }

  oauthStatus(id: string): OAuthStatus {
    return this.oauth?.status(id) ?? { connected: false, hasRefresh: false };
  }

  summary(row: Item) {
    const cfg = (row.config ?? {}) as Partial<StoredConfig>;
    const base = sanitize(row);
    const target =
      cfg.transport === "streamable-http"
        ? cfg.url
        : cfg.transport === "stdio"
          ? [cfg.command, ...(cfg.args ?? [])].filter(Boolean).join(" ")
          : "";
    return {
      ...base,
      transport: cfg.transport ?? "stdio",
      target,
      headerKeys: cfg.transport === "streamable-http" ? (cfg.headerKeys ?? []) : [],
      envKeys: cfg.transport === "stdio" ? (cfg.envKeys ?? []) : [],
      oauth:
        cfg.transport === "streamable-http"
          ? {
              ...(cfg.oauth ?? {}),
              ...this.oauthStatus(row.id),
            }
          : undefined,
    };
  }

  detail(id: string) {
    const row = this.store.need(id, "connector");
    return {
      ...row,
      config: row.config as StoredConfig,
      oauthStatus: this.oauthStatus(id),
    };
  }

  async startOAuth(id: string, redirectUri: string) {
    ensure(this.oauth, "凭据存储不可用", 500);
    const row = this.store.need(id, "connector");
    const cfg = row.config as StoredConfig;
    ensure(
      cfg.transport === "streamable-http",
      "仅 HTTP 类型的 MCP 连接支持 OAuth 授权",
      400,
    );
    return this.oauth.start(id, cfg.url, redirectUri, {
      clientId: cfg.oauth?.clientId,
      clientSecret: this.credentials?.get(oauthClientKey(id)),
      scope: cfg.oauth?.scope,
    });
  }

  async completeOAuth(state: string, code: string) {
    ensure(this.oauth, "凭据存储不可用", 500);
    const result = await this.oauth.complete(state, code);
    await this.close(result.connectorId);
    this.store.emit("connector.updated", "", result.connectorId);
    return result;
  }

  async logoutOAuth(id: string) {
    this.store.need(id, "connector");
    this.oauth?.clear(id);
    await this.close(id);
    this.store.emit("connector.updated", "", id);
    return this.detail(id);
  }

  async close(id: string) {
    const client = this.pool.get(id);
    this.pool.delete(id);
    await client?.close().catch(() => {});
  }

  #buildHttpFetch(connectorId: string) {
    const savedHeaders = readSecretMap(this.credentials, headersKey(connectorId));
    const hasExplicitAuth = Object.keys(savedHeaders).some(
      (k) => k.toLowerCase() === "authorization",
    );
    const oauth = this.oauth;

    return async (
      input: string | URL | Request,
      init?: RequestInit,
    ): Promise<Response> => {
      const send = async (forceRefresh: boolean) => {
        const headers = new Headers(init?.headers);
        for (const [k, v] of Object.entries(savedHeaders)) {
          if (!headers.has(k)) headers.set(k, v);
        }
        if (!hasExplicitAuth && oauth) {
          const token = await oauth.accessToken(connectorId, forceRefresh);
          if (token) headers.set("Authorization", `Bearer ${token}`);
        }
        return fetch(input, { ...init, headers, redirect: "error" });
      };

      let res = await send(false);
      if (res.status === 401 && !hasExplicitAuth && oauth) {
        const refreshed = await oauth.accessToken(connectorId, true);
        if (refreshed) {
          await res.body?.cancel().catch(() => {});
          res = await send(false);
        }
      }
      if (res.status === 401) {
        await res.body?.cancel().catch(() => {});
        throw new Problem(
          "此 MCP 服务需要 OAuth 授权，请先点击「授权登录」",
          401,
        );
      }
      return res;
    };
  }

  async connect(connector: Item) {
    const active = this.pool.get(connector.id);
    if (active) return active;
    const cfg = connector.config as StoredConfig;
    const client = new Client({ name: "suo", version: "0.2.0" });
    const transport =
      cfg.transport === "stdio"
        ? new StdioClientTransport({
            command: cfg.command,
            args: cfg.args ?? [],
            ...(cfg.cwd ? { cwd: cfg.cwd } : {}),
            stderr: "ignore",
            env: Object.fromEntries(
              Object.entries({
                ...process.env,
                ...readSecretMap(this.credentials, envKey(connector.id)),
              }).filter(([, v]) => typeof v === "string") as [string, string][],
            ),
          })
        : new StreamableHTTPClientTransport(new URL(cfg.url), {
            fetch: this.#buildHttpFetch(connector.id),
            requestInit: { redirect: "error" },
          });
    try {
      await client.connect(transport, { timeout: 15000 });
      this.pool.set(connector.id, client);
      client.onclose = () => {
        if (this.pool.get(connector.id) === client)
          this.pool.delete(connector.id);
      };
      return client;
    } catch (e) {
      await client.close().catch(() => {});
      throw e;
    }
  }

  async discover(id: string) {
    const row = this.store.need(id, "connector");
    const client = await this.connect(row);
    let cursor: string | undefined;
    const tools: any[] = [];
    let pages = 0;
    do {
      ensure(++pages <= 30, "连接返回的工具页数过多");
      const page = await client.listTools({ cursor }, { timeout: 15000 });
      for (const t of page.tools) {
        const name = `ext_${row.title}_${t.name}`.replace(/[^\w-]/g, "_");
        ensure(!tools.some((x) => x.name === name), "工具名称冲突");
        tools.push({
          name,
          remote: t.name,
          annotations: t.annotations,
          schema: t.inputSchema,
          description: t.description || t.name,
          hash: digest(t),
        });
      }
      cursor = page.nextCursor;
      ensure(tools.length <= 256, "连接包含的工具数量超过上限");
    } while (cursor);
    const allowed = row.allowed.filter((n: string) =>
      tools.some(
        (t) =>
          t.name === n &&
          row.tools.find((p: any) => p.name === n)?.hash === t.hash,
      ),
    );
    return this.store.patch(
      id,
      { tools, allowed, enabled: row.enabled && allowed.length > 0 },
      row.revision,
    );
  }

  validate(schema: any, args: unknown) {
    const Constructor = schema.$schema?.includes("2020-12") ? Ajv2020 : Ajv;
    const validator = new Constructor({
      strict: false,
      validateFormats: false,
      ownProperties: true,
    });
    ensure(!schema.$async, "不支持异步参数校验");
    const validate = validator.compile(schema);
    ensure(
      validate(args),
      "工具参数不符合定义：" + validator.errorsText(validate.errors),
    );
  }

  async call(id: string, name: string, args: any, hash: string) {
    const current = this.store.need(id, "connector");
    ensure(
      current.enabled && current.allowed.includes(name),
      "此连接的工具授权已撤销",
      403,
    );
    const tool = current.tools.find((t: any) => t.name === name);
    ensure(
      tool && tool.hash === hash,
      "工具定义已变更，请重新测试并授权",
      403,
    );
    this.validate(tool.schema, args);
    const client = await this.connect(current);
    let result: any;
    try {
      result = await client.callTool(
        { name: tool.remote, arguments: args },
        { timeout: 30000 },
      );
    } catch (error) {
      await this.close(id);
      throw error;
    }
    ensure(!result.isError, "外部工具返回错误");
    const json = JSON.stringify(result.structuredContent ?? result.content);
    return json.length <= 16384
      ? json
      : JSON.stringify({ truncated: true, preview: json.slice(0, 12000) });
  }
}
