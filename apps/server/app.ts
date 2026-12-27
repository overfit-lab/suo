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
import { registerEventStream } from "./sse.ts";
import { createApi } from "./http.ts";
import { oauthPage } from "./oauthPage.ts";
import { err } from "../../packages/core/life.ts";
import { ensure, Problem } from "../../packages/storage/index.ts";
import { QqChannel } from "../../packages/qq/channel.ts";
import { WeixinChannel } from "../../packages/weixin/channel.ts";

export const secret = () => randomBytes(32).toString("base64url");

function queryText(value: unknown) {
  return typeof value === "string" ? value : undefined;
}

export async function createServer(home: string, dev = false) {
  const app = Fastify({
    bodyLimit: 768 * 1024,
    logger: false,
    forceCloseConnections: true,
  });
  const core = new Suo(home);
  const qq = new QqChannel(core);
  const weixin = new WeixinChannel(core);
  core.channels.qq = qq;
  core.channels.weixin = weixin;
  core.channels.email = core.email;
  const s = core.s;
  const cliToken = secret();
  const prefix = "/api/v1";
  const ui = fileURLToPath(new URL("../web/dist/", import.meta.url));
  await app.register(multipart, {
    limits: { files: 1 },
  });
  app.addHook("onRequest", async (req, reply) => {
    const { localAddress, remoteAddress, localPort } = req.socket;
    const isLoopback = (addr?: string) =>
      addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1";
    const allowedHosts = new Set([
      localPort === 80 ? "127.0.0.1" : `127.0.0.1:${localPort}`,
      localPort === 80 ? "localhost" : `localhost:${localPort}`,
      localPort === 80 ? "[::1]" : `[::1]:${localPort}`,
    ]);
    const reqHost = req.headers.host ?? "";
    ensure(
      isLoopback(localAddress) &&
        isLoopback(remoteAddress) &&
        allowedHosts.has(reqHost),
      "仅允许本机访问",
      403,
    );
    const origin = req.headers.origin;
    ensure(
      !origin ||
        [...allowedHosts].some((host) => origin === `http://${host}`),
      "请求来源无效",
      403,
    );
    reply
      .header("X-Content-Type-Options", "nosniff")
      .header("Referrer-Policy", "no-referrer")
      .header("X-Frame-Options", "DENY");
    if (!dev)
      reply.header(
        "Content-Security-Policy",
        "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'",
      );
    if (!req.url.startsWith("/api/")) return;
    reply.header("Cache-Control", "no-store");
    const site = req.headers["sec-fetch-site"];
    ensure(
      !site || site === "same-origin" || site === "none",
      "请求来源无效",
      403,
    );
  });
  app.setErrorHandler((error: unknown, req, reply) => {
    const status =
      error instanceof z.ZodError
        ? 422
        : error instanceof Problem
          ? error.statusCode
          : 500;
    reply.code(status).send({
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
              .map((issue) => issue.path.join(".") + " " + issue.message)
              .join("，")
          : err(error),
      traceId: req.id,
    });
  });

  const api = createApi(app, { prefix, cliToken, store: s });
  api.route(
    "POST",
    "/shutdown",
    () => {
      ensure(
        !core.active.size && !core.busy,
        "有任务仍在执行，请先完成或停止任务",
        409,
      );
      setTimeout(() => void app.close(), 120);
      return { ok: true };
    },
    { auth: "cli" },
  );

  registerEventStream(app, prefix, core, cliToken);
  registerStartChat(api, core);

  app.get("/oauth/mcp/callback", async (req, reply) => {
    const query =
      req.query && typeof req.query === "object"
        ? (req.query as Record<string, unknown>)
        : {};
    const state = queryText(query.state);
    const code = queryText(query.code);
    const error = queryText(query.error);
    const description = queryText(query.error_description);
    reply.type("text/html; charset=utf-8");
    if (error)
      return reply
        .code(400)
        .send(oauthPage("授权未完成", description || error || "授权被取消或失败", false));
    if (!state || !code)
      return reply
        .code(400)
        .send(oauthPage("授权参数缺失", "缺少 state 或 code，请返回重新发起授权。", false));
    try {
      await core.mcp.completeOAuth(state, code);
      return reply
        .code(200)
        .send(
          oauthPage(
            "MCP 授权成功",
            "已保存访问令牌，可以关闭此标签页并返回梭点击「测试连接」。",
            true,
          ),
        );
    } catch (error) {
      return reply
        .code(400)
        .send(oauthPage("MCP 授权失败", err(error), false));
    }
  });

  registerRoutes({ app, core, s, cliToken, prefix, dev, ui, qq, weixin, api });

  if (dev) {
    const { createServer: makeVite } = await import("vite");
    const vite = await makeVite({
      root: fileURLToPath(new URL("../web/", import.meta.url)),
      server: { middlewareMode: true, hmr: false },
    });
    app.addHook("onClose", () => vite.close());
    app.setNotFoundHandler((_req, res) => {
      res.hijack();
      vite.middlewares(_req.raw, res.raw, () => res.raw.end());
    });
  } else if (existsSync(ui)) {
    await app.register(staticFiles, { root: ui });
    app.setNotFoundHandler((req, res) =>
      req.url.startsWith("/api/")
        ? res.code(404).send({ message: "未找到接口" })
        : res.sendFile("index.html"),
    );
  } else {
    app.setNotFoundHandler((req, res) =>
      res.code(404).send({ message: "未找到接口" }),
    );
  }
  app.addHook("onClose", async () => core.close());
  return { app, core, cliToken };
}
