import { registerStartChat } from "./startChat.ts";
import Fastify from "fastify";
import multipart from "@fastify/multipart";
import staticFiles from "@fastify/static";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { Suo } from "../../packages/core/index.ts";
import { registerRoutes } from "./routes.ts";
import { err } from "../../packages/core/life.ts";
import { ensure } from "../../packages/storage/index.ts";
import { QqChannel } from "./qq-channel.ts";
export const secret = () => randomBytes(32).toString("base64url");
export async function createServer(home: string, dev = false) {
  const app = Fastify({
    bodyLimit: 768 * 1024,
    logger: false,
    forceCloseConnections: true,
  });
  const core = new Suo(home);
  const qq = new QqChannel(core);
  core.channels.qq = qq;
  const s = core.s;
  const cliToken = secret();
  const prefix = "/api/v1";
  const ui = fileURLToPath(new URL("../web/dist/", import.meta.url));
  await app.register(multipart, {
    limits: { files: 1, fileSize: 20 * 1024 * 1024 },
  });
  app.addHook("onRequest", async (req, res) => {
    const { localAddress, remoteAddress, localPort } = req.socket;
    const host = localPort === 80 ? "127.0.0.1" : `127.0.0.1:${localPort}`;
    ensure(
      localAddress === "127.0.0.1" &&
        remoteAddress === "127.0.0.1" &&
        req.headers.host === host,
      "仅允许本机访问",
      403,
    );
    const origin = req.headers.origin;
    ensure(!origin || origin === `http://${host}`, "请求来源无效", 403);
    res
      .header("X-Content-Type-Options", "nosniff")
      .header("Referrer-Policy", "no-referrer")
      .header("X-Frame-Options", "DENY");
    if (!dev)
      res.header(
        "Content-Security-Policy",
        "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'",
      );
    if (!req.url.startsWith("/api/")) return;
    res.header("Cache-Control", "no-store");
    const site = req.headers["sec-fetch-site"];
    ensure(
      !site || site === "same-origin" || site === "none",
      "请求来源无效",
      403,
    );
    if (req.routeOptions.url === prefix + "/bridge") return;
    if (req.headers.authorization !== undefined) {
      ensure(
        req.headers.authorization === `Bearer ${cliToken}`,
        "终端凭据已失效",
        401,
      );
      return;
    }
    if (req.method !== "GET")
      ensure(req.headers["x-suo"] === "1", "缺少请求标识", 403);
  });
  app.setErrorHandler((error: any, req, res) => {
    const status = error instanceof z.ZodError ? 422 : error.statusCode || 500;
    res.code(status).send({
      code:
        (
          {
            400: "BAD_REQUEST",
            401: "UNAUTHENTICATED",
            403: "FORBIDDEN",
            404: "NOT_FOUND",
            409: "CONFLICT",
            413: "TOO_LARGE",
            422: "INVALID_INPUT",
            429: "RATE_LIMITED",
            503: "UNAVAILABLE",
          } as Record<number, string>
        )[status] || (status >= 500 ? "INTERNAL" : "REQUEST_FAILED"),
      retryable: status === 429 || status === 503,
      message:
        error instanceof z.ZodError
          ? error.issues
              .slice(0, 3)
              .map((i) => i.path.join(".") + " " + i.message)
              .join("，")
          : err(error),
      traceId: req.id,
    });
  });
  app.post(prefix + "/shutdown", async (req) => {
    ensure(
      req.headers.authorization === `Bearer ${cliToken}`,
      "请在本地终端停止服务",
      403,
    );
    ensure(
      !core.active.size && !core.busy,
      "有任务仍在执行，请先完成或停止任务",
      409,
    );
    setTimeout(() => void app.close(), 120);
    return { ok: true };
  });
  app.post(prefix + "/bridge", async (req) => {
    const tools = core.runtime.bridges.get(
      req.headers.authorization?.replace(/^Bearer /, "") || "",
    );
    ensure(tools, "Authorization expired", 403);
    const body = req.body as any;
    if (body.op === "list") {
      return {
        tools: Object.entries(tools)
          .filter(([, t]) => t.listed)
          .map(([name, t]) => ({
            name,
            description: t.description,
            schema: t.parameters,
          })),
        resources: [
          { id: "status", title: "Current execution status", uri: "status://current" },
        ],
      };
    }
    if (body.op === "read" && body.id === "status")
      return tools.status_get.call({});
    ensure(
      body.op === "call" && Object.hasOwn(tools, body.name),
      "Tool unavailable",
      403,
    );
    return tools[body.name].call(body.args);
  });
  app.get("/oauth/mcp/callback", async (req, res) => {
    const q = (req.query ?? {}) as Record<string, string | undefined>;
    const escapeHtml = (text: string) =>
      text
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
    const page = (title: string, body: string, ok: boolean) =>
      `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title><style>body{font-family:system-ui,sans-serif;max-width:460px;margin:14vh auto;padding:24px;color:#111;line-height:1.6}h1{font-size:18px;margin:0 0 8px;color:${ok ? "#0f766e" : "#b91c1c"}}p{margin:0;color:#444;font-size:14px}</style></head><body><h1>${escapeHtml(title)}</h1><p>${escapeHtml(body)}</p></body></html>`;
    res.type("text/html; charset=utf-8");
    if (q.error) {
      return res
        .code(400)
        .send(
          page(
            "授权未完成",
            q.error_description || q.error || "授权被取消或失败",
            false,
          ),
        );
    }
    if (!q.state || !q.code) {
      return res
        .code(400)
        .send(page("授权参数缺失", "缺少 state 或 code，请返回重新发起授权。", false));
    }
    try {
      await core.mcp.completeOAuth(q.state, q.code);
      return res
        .code(200)
        .send(
          page(
            "MCP 授权成功",
            "已保存访问令牌，可以关闭此标签页并返回梭点击「测试连接」。",
            true,
          ),
        );
    } catch (error) {
      return res
        .code(400)
        .send(page("MCP 授权失败", err(error), false));
    }
  });
  app.get(prefix + "/events", async (req, res) => {
    res.hijack();
    const raw = res.raw;
    raw.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-store",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    const send = (row: any) =>
      raw.write(
        `id: ${row.id}\nevent: changes\ndata: ${JSON.stringify(row)}\n\n`,
      );
    const delta = (row: any) =>
      raw.write(`event: delta\ndata: ${JSON.stringify(row)}\n\n`);
    const last = Number(
      req.headers["last-event-id"] || (req.query as any).cursor || 0,
    );
    const events = s.db
      .prepare(
        "SELECT id,at,type,conversation,ref FROM events WHERE id>? ORDER BY id LIMIT 201",
      )
      .all(last)
      .map((row) => {
        const value = row as {
          id: number;
          at: number;
          type: string;
          conversation: string;
          ref: string;
        };
        return {
          id: value.id,
          at: value.at,
          type: value.type,
          conversationId: value.conversation,
          ref: value.ref,
        };
      });
    if (events.length > 200 || !last) send({ type: "refresh", id: s.cursor() });
    else {
      for (const event of events) send(event);
      raw.write(": ready\n\n");
    }
    s.events.on("event", send);
    s.events.on("delta", delta);
    const timer = setInterval(() => raw.write(": heartbeat\n\n"), 15000);
    raw.on("close", () => {
      clearInterval(timer);
      s.events.off("event", send);
      s.events.off("delta", delta);
    });
  });
  registerStartChat(app, prefix, core);
  app.post(prefix + "/artifacts", async (req, res) => {
    const conversationId = String(
      (req.query as { conversationId?: string }).conversationId || "main",
    );
    s.need(conversationId, "conversation");
    const data = await req.file();
    ensure(data, "没有上传文件");
    const bytes = await data.toBuffer();
    return res
      .code(201)
      .send(core.conversations.file(conversationId, data.filename, bytes));
  });
  app.get(prefix + "/artifacts/:id/versions/:version", async (req, res) => {
    const { id, version } = req.params as any;
    ensure(version === "1", "版本不存在", 404);
    const file = s.need(id, "file");
    const { createReadStream } = await import("node:fs");
    return res
      .type("application/octet-stream")
      .header(
        "Content-Disposition",
        `attachment; filename*=UTF-8''${encodeURIComponent(file.title)}`,
      )
      .send(createReadStream(core.conversations.path(file.id)));
  });
  registerRoutes({ app, core, s, cliToken, prefix, dev, ui, qq });
  if (dev) {
    const { createServer: makeVite } = await import("vite");
    const vite = await makeVite({
      root: fileURLToPath(new URL("../web/", import.meta.url)),
      server: { middlewareMode: true, hmr: false },
    });
    app.addHook("onClose", () => vite.close());
    app.setNotFoundHandler((req, res) => {
      res.hijack();
      vite.middlewares(req.raw, res.raw, () => res.raw.end());
    });
  } else if (existsSync(ui)) {
    await app.register(staticFiles, { root: ui });
    app.setNotFoundHandler((req, res) =>
      req.url.startsWith("/api/")
        ? res.code(404).send({ message: "未找到接口" })
        : res.sendFile("index.html"),
    );
  }
  app.addHook("onClose", async () => core.close());
  return { app, core, cliToken };
}
