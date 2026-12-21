import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { fixture } from "./fixture.ts";
import { action } from "../packages/core/commands.ts";

async function readBody(req: IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8");
}

function startMockOAuthMcpServer() {
  let activeToken = "tok-initial";
  let refreshCount = 0;
  let listToolsCalls = 0;
  const codes = new Map<string, { challenge: string; clientId: string }>();

  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const addr = server.address() as { port: number };
    const origin = `http://127.0.0.1:${addr.port}`;
    const url = new URL(req.url || "/", origin);

    if (url.pathname === "/.well-known/oauth-protected-resource") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          resource: `${origin}/mcp`,
          authorization_servers: [origin],
          scopes_supported: ["mcp:tools"],
        }),
      );
      return;
    }

    if (url.pathname === "/.well-known/oauth-authorization-server") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          issuer: origin,
          authorization_endpoint: `${origin}/oauth/authorize`,
          token_endpoint: `${origin}/oauth/token`,
          registration_endpoint: `${origin}/oauth/register`,
        }),
      );
      return;
    }

    if (url.pathname === "/oauth/register" && req.method === "POST") {
      const body = JSON.parse(await readBody(req));
      assert.equal(body.client_name, "Suo");
      res.writeHead(201, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ client_id: "dyn-client-1" }));
      return;
    }

    if (url.pathname === "/oauth/token" && req.method === "POST") {
      const form = new URLSearchParams(await readBody(req));
      const grant = form.get("grant_type");
      if (grant === "authorization_code") {
        const entry = codes.get(form.get("code") || "");
        assert.ok(entry, "unknown auth code");
        const verifier = form.get("code_verifier") || "";
        const computed = createHash("sha256").update(verifier).digest("base64url");
        assert.equal(computed, entry.challenge, "PKCE mismatch");
        assert.equal(form.get("client_id"), entry.clientId);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            access_token: activeToken,
            refresh_token: "ref-1",
            expires_in: 3600,
          }),
        );
        return;
      }
      if (grant === "refresh_token") {
        assert.equal(form.get("refresh_token"), "ref-1");
        refreshCount++;
        activeToken = `tok-refreshed-${refreshCount}`;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            access_token: activeToken,
            refresh_token: "ref-1",
            expires_in: 3600,
          }),
        );
        return;
      }
      res.writeHead(400).end("unsupported grant");
      return;
    }

    if (url.pathname === "/mcp" && req.method === "POST") {
      const auth = req.headers.authorization;
      const apiKey = req.headers["x-api-key"];
      const authorized =
        auth === `Bearer ${activeToken}` || apiKey === "secret-header-key";
      if (!authorized) {
        res.writeHead(401, {
          "WWW-Authenticate": `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource", scope="mcp:tools"`,
        });
        res.end("Unauthorized");
        return;
      }
      const rpc = JSON.parse(await readBody(req));
      if (rpc.method === "initialize") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: rpc.id,
            result: {
              protocolVersion: "2025-06-18",
              capabilities: { tools: {} },
              serverInfo: { name: "mock-mcp", version: "1.0.0" },
            },
          }),
        );
        return;
      }
      if (rpc.method === "notifications/initialized") {
        res.writeHead(202).end();
        return;
      }
      if (rpc.method === "tools/list") {
        listToolsCalls++;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: rpc.id,
            result: {
              tools: [
                {
                  name: "ping",
                  description: "Return pong",
                  inputSchema: {
                    type: "object",
                    properties: { msg: { type: "string" } },
                    required: ["msg"],
                  },
                },
              ],
            },
          }),
        );
        return;
      }
      if (rpc.method === "tools/call") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: rpc.id,
            result: {
              content: [{ type: "text", text: `pong:${rpc.params.arguments.msg}` }],
            },
          }),
        );
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result: {} }));
      return;
    }

    res.writeHead(404).end();
  });

  return {
    server,
    issueCode(challenge: string, clientId: string) {
      const code = "code-" + Math.random().toString(36).slice(2);
      codes.set(code, { challenge, clientId });
      return code;
    },
    rotateToken() {
      activeToken = "tok-rotated-server-side";
    },
    getRefreshCount: () => refreshCount,
    getListToolsCalls: () => listToolsCalls,
  };
}

test("MCP supports CRUD, custom headers, OAuth 2.1 + PKCE, automatic refresh, and clean deletion", async (t) => {
  const { core } = fixture(t);
  const mock = startMockOAuthMcpServer();
  await new Promise<void>((resolve) => mock.server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>((resolve) => mock.server.close(() => resolve())));
  const port = (mock.server.address() as { port: number }).port;
  const mcpUrl = `http://127.0.0.1:${port}/mcp`;

  // 1. Add HTTP connector with custom header & test
  const headerConn = await action(core, "main", "mcp.add", {
    title: "header_srv",
    config: {
      transport: "streamable-http",
      url: mcpUrl,
      headers: { "X-Api-Key": "secret-header-key" },
    },
  });
  const discovered = await action(core, "main", "mcp.test", { id: headerConn.id });
  assert.equal(discovered.tools.length, 1);
  assert.equal(discovered.tools[0].name, "ext_header_srv_ping");

  // Authorize & call without re-running tools/list
  await action(core, "main", "mcp.authorize", {
    id: headerConn.id,
    allowed: ["ext_header_srv_ping"],
  });
  const beforeCalls = mock.getListToolsCalls();
  const reply = await core.mcp.call(
    headerConn.id,
    "ext_header_srv_ping",
    { msg: "hi" },
    discovered.tools[0].hash,
  );
  assert.match(reply, /pong:hi/);
  assert.equal(mock.getListToolsCalls(), beforeCalls);

  // Update title while preserving secret header
  await action(core, "main", "mcp.update", {
    id: headerConn.id,
    title: "header_srv_v2",
    config: {
      transport: "streamable-http",
      url: mcpUrl,
    },
  });
  const detail = core.mcp.detail(headerConn.id);
  assert.equal(detail.title, "header_srv_v2");
  assert.equal(detail.config.transport, "streamable-http");
  assert.deepEqual(detail.config.headerKeys, ["X-Api-Key"]);

  // Delete connector cleans up row & credentials
  await action(core, "main", "mcp.delete", { id: headerConn.id });
  assert.equal(core.s.get(headerConn.id), undefined);
  assert.equal(core.runtime.credentials.get(`mcp_headers:${headerConn.id}`), undefined);

  // 2. OAuth 2.1 + PKCE connector
  const oauthConn = await action(core, "main", "mcp.add", {
    title: "oauth_srv",
    config: {
      transport: "streamable-http",
      url: mcpUrl,
    },
  });

  // Without OAuth token, test fails with 401
  await assert.rejects(
    action(core, "main", "mcp.test", { id: oauthConn.id }),
    (err: any) => err.statusCode === 401,
  );

  // Start OAuth (discovers RFC 9728 + RFC 8414 + registers RFC 7591)
  const { authUrl, state } = await core.mcp.startOAuth(
    oauthConn.id,
    "http://127.0.0.1:4317/oauth/mcp/callback",
  );
  const parsedAuth = new URL(authUrl);
  assert.equal(parsedAuth.searchParams.get("client_id"), "dyn-client-1");
  assert.equal(parsedAuth.searchParams.get("code_challenge_method"), "S256");
  const challenge = parsedAuth.searchParams.get("code_challenge")!;
  const code = mock.issueCode(challenge, "dyn-client-1");

  // Complete OAuth
  await core.mcp.completeOAuth(state, code);
  assert.equal(core.mcp.oauthStatus(oauthConn.id).connected, true);

  // Discover & authorize tool
  const oauthDiscovered = await action(core, "main", "mcp.test", { id: oauthConn.id });
  assert.equal(oauthDiscovered.tools.length, 1);
  await action(core, "main", "mcp.authorize", {
    id: oauthConn.id,
    allowed: ["ext_oauth_srv_ping"],
  });

  // Simulate server rejecting old token -> automatic refresh_token retry succeeds
  mock.rotateToken();
  const refreshedReply = await core.mcp.call(
    oauthConn.id,
    "ext_oauth_srv_ping",
    { msg: "after-refresh" },
    oauthDiscovered.tools[0].hash,
  );
  assert.match(refreshedReply, /pong:after-refresh/);
  assert.equal(mock.getRefreshCount(), 1);

  // OAuth logout clears token
  await action(core, "main", "mcp.oauth_logout", { id: oauthConn.id });
  assert.equal(core.mcp.oauthStatus(oauthConn.id).connected, false);
});
