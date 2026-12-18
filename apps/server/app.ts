import { activityFor } from "../../packages/core/activity.ts";
import { readProfile, writeProfile } from "../../packages/storage/profile.ts";
import { inboxPage } from "../../packages/core/inbox.ts";
import { searchService } from "../../packages/tools/web.ts";
import Fastify from "fastify";
import multipart from "@fastify/multipart";
import staticFiles from "@fastify/static";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { Suo } from "../../packages/core/index.ts";
import { action, slash, backend } from "../../packages/core/commands.ts";
import { err } from "../../packages/core/life.ts";
import { ensure, digest } from "../../packages/storage/index.ts";
import {
  commands,
  workspaceDirectory,
} from "../../packages/contracts/index.ts";
import { sanitize } from "../../packages/context/index.ts";
import { apiKey } from "../../packages/storage/credentials.ts";
import { ledger } from "../../packages/memory/ledger.ts";
export const secret = () => randomBytes(32).toString("base64url");
export async function createServer(home: string, dev = false) {
  const app = Fastify({
    bodyLimit: 768 * 1024,
    logger: false,
    forceCloseConnections: true,
  });
  const core = new Suo(home);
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
    ensure(tools, "授权已失效", 403);
    const body = req.body as any;
    if (body.op === "list") {
      return {
        tools: Object.entries(tools).map(([name, t]) => ({
          name,
          description: t.description,
          schema: t.parameters,
        })),
        resources: [
          { id: "status", title: "当前执行状态", uri: "suo://current/status" },
        ],
      };
    }
    if (body.op === "read" && body.id === "status")
      return tools.status_get.call({});
    ensure(
      body.op === "call" && Object.hasOwn(tools, body.name),
      "工具不可用",
      403,
    );
    return tools[body.name].call(body.args);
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
      .prepare("SELECT * FROM events WHERE id>? ORDER BY id LIMIT 201")
      .all(last);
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
  app.post(prefix + "/artifacts", async (req, res) => {
    const chat = String((req.query as any).chat || "main");
    s.need(chat, "chat");
    const data = await req.file();
    ensure(data, "没有上传文件");
    const bytes = await data.toBuffer();
    return res.code(201).send(core.chats.file(chat, data.filename, bytes));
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
      .send(createReadStream(core.chats.path(file.id)));
  });
  type Handler = (id: string, args: any, query: any, cli: boolean) => any;
  function route(
    method: "GET" | "POST" | "PATCH" | "DELETE",
    path: string,
    fn: Handler,
  ) {
    app.route({
      method,
      url: prefix + path,
      handler: async (req, res) => {
        const id = (req.params as any)?.id;
        const args = (req.body as any) || {};
        const key = req.headers["idempotency-key"];
        const cli = req.headers.authorization === `Bearer ${cliToken}`;
        const response = async () => fn(id, args, req.query, cli);
        if (path.endsWith("/messages") && method === "POST") res.code(202);
        if (path === "/conversations" && method === "POST") res.code(201);
        if (
          method === "GET" ||
          !key ||
          path === "/keys" ||
          path === "/search-keys" ||
          path === "/providers" ||
          path.endsWith("/messages")
        )
          return response();
        ensure(typeof key === "string" && key.length < 160, "请求编号无效");
        const hash = digest([method, req.url, args]);
        const cached = s.db
          .prepare("SELECT * FROM requests WHERE key=?")
          .get("op:" + key);
        if (cached) {
          ensure(cached.hash === hash, "请求编号冲突", 409);
          return JSON.parse(String(cached.response));
        }
        ensure(!pending.has(key), "请求处理中", 409);
        pending.add(key);
        try {
          const data = await response();
          if (data?.id && s.get(data.id))
            s.once("op:" + key, [method, req.url, args], () => ({
              id: data.id,
            }));
          return data;
        } finally {
          pending.delete(key);
        }
      },
    });
  }
  const pending = new Set<string>();
  route("GET", "/profile/:id", (id) => readProfile(s, id));
  route("PATCH", "/profile/:id", (id, body) => writeProfile(s, id, body));
  route("GET", "/inbox", (_, __, q) => inboxPage(s, q.filter, q.before));
  route("GET", "/bootstrap", () => core.snapshot());
  route("POST", "/assistants/refresh", () => core.runtime.installed(true));
  route("GET", "/health", () => ({ ok: true, web: dev || existsSync(ui) }));
  route("GET", "/models", () => core.runtime.availableModels());
  route("GET", "/providers", () => core.runtime.providers());
  route("POST", "/providers", (_, body) => core.runtime.save(body));
  route("POST", "/search-keys", (_, body) => {
    const { provider, key } = z
      .object({ provider: searchService, key: apiKey })
      .strict()
      .parse(body);
    core.runtime.credentials.set("search." + provider, key);
    s.emit("search.updated", "", provider);
    return { ok: true };
  });
  route("POST", "/keys", (_, body) => {
    const { provider, key } = z
      .object({ provider: z.string().min(1), key: apiKey })
      .strict()
      .parse(body);
    core.runtime.setKey(provider, key);
    return { ok: true };
  });
  route("GET", "/conversations", (_, _body, q) => {
    const ids = q.q ? s.search(q.q, undefined, 200).map((m) => m.chat) : [];
    return core
      .snapshot()
      .chats.filter(
        (c) =>
          !!c.archived === (q.archived === "true") &&
          (!q.parentId || c.parentId === q.parentId) &&
          (!q.projectId || c.projectId === q.projectId) &&
          (!q.q || c.title.includes(q.q) || ids.includes(c.id)),
      );
  });
  route("POST", "/conversations", (_, body) => {
    if (body.backend) backend(core, body.backend);
    const c = core.chats.new(body);
    core.drain();
    return { id: c.id, conversationId: c.id, revision: c.revision };
  });
  route("GET", "/conversations/:id", (id) => s.need(id, "chat"));
  route("GET", "/conversations/:id/options", (id) => {
    const chat = s.need(id, "chat");
    const name = chat.backend || s.prefs()["agent.default"];
    if (!name) return {};
    backend(core, name);
    return core.runtime.options(name, chat.model);
  });
  route("PATCH", "/conversations/:id", (id, args) => {
    if (args.backend) backend(core, args.backend);
    return sanitize(core.chats.change(id, args));
  });
  route("DELETE", "/conversations/:id", (id, args) => {
    ensure(args.confirmed, "删除前需要确认");
    core.chats.remove(id, args.expectedRevision);
    return { ok: true };
  });
  route("POST", "/conversations/:id/read", (id, args) => {
    const c = s.need(id, "chat");
    const seq = Math.min(c.lastSeq || 0, Number(args.throughSeq));
    if (seq > (c.read || 0)) s.patch(id, { read: seq });
    return { ok: true };
  });
  route("GET", "/conversations/:id/queue", (id) =>
    s.queue().filter((m) => m.chat === id),
  );
  route("GET", "/conversations/:id/messages", (id, _body, q) => {
    const c = s.need(id, "chat");
    const messages = s.messages(
      id,
      Number(q.beforeSeq) || undefined,
      Math.min(250, Math.max(1, +q.limit || 100)),
      q.topicId,
    );
    const live = core.live.get(id);
    const turns = activityFor(s, id, messages, live?.id);
    return {
      messages: messages.map((row) => ({
        ...row,
        reference: core.chats.reference(row),
        activity:
          row.role !== "user" && !row.meta.suppressed
            ? turns.get(row.meta.runId)
            : undefined,
      })),
      live: live ? { ...live, activity: turns.get(live.id) } : null,
      historyRevision: c.historyRevision || 0,
      revision: c.revision,
    };
  });
  route("POST", "/conversations/:id/messages", (id, body, _query, cli) => {
    ensure(!cli || id === "main", "CLI 只连接主对话");
    return core.submit(id, body, cli ? "cli" : "web");
  });
  route("POST", "/conversations/:id/rewind", (id, body, _query, cli) => {
    ensure(!cli, "请在网页中修改聊天", 403);
    const result = core.chats.rewind(id, body);
    if (result.messageId) core.drain();
    return result;
  });
  route("GET", "/messages/:id", (id) => {
    const msg = s.msg(id);
    const run = s.all("run", msg.chat).find((r) => r.messageId === id);
    return {
      msg,
      run,
      response: run?.response ? (s.findMessage(run.response) ?? null) : null,
      approval:
        run?.status === "running"
          ? s
              .all("approval", msg.chat, 100)
              .find(
                (a) => a.status === "pending" && a.details?.runId === run.id,
              )
          : undefined,
    };
  });
  route("GET", "/search", (_, _body, q) =>
    s.search(String(q.q || "").slice(0, 200), q.chat),
  );
  route("GET", "/commands", () => commands);
  route("POST", "/commands", (_, body, _query, cli) => {
    ensure(!cli || !body.text.trim().startsWith("/chat"), "聊天管理请使用 Web");
    return slash(
      core,
      cli ? "main" : body.chat || "main",
      body.text,
      body.confirmed,
      body.confirmation,
    );
  });
  route("POST", "/actions", async (_, body) => {
    const result = await action(
      core,
      body.chat || "main",
      body.op,
      body.args || {},
    );
    core.drain();
    return result;
  });
  route("GET", "/memory/:id/index", (id) => core.memory.catalog(id));
  route("GET", "/memory/:id", (id, _, q) =>
    core.memory.page(id, {
      query: q.q,
      offset: Number(q.offset || 0),
      limit: Number(q.limit || 20),
    }),
  );
  route("GET", "/memory/:id/ledger", (chat) =>
    ledger(core.memory, chat, core.tree.visibleRules(chat)),
  );
  route("GET", "/tree", () => core.tree.root());
  route("GET", "/tree/history", () => s.all("execution", undefined, 100));
  route("GET", "/tree/revisions", () => s.all("ruleVersion"));
  route("GET", "/skills/:id/evidence", (id) => {
    const skill = s.need(id, "skill");
    return [...s.all("skillRun", skill.chat), ...s.all("skillTest", skill.chat)]
      .filter((r) => r.skill === id)
      .sort((left, right) => right.created - left.created)
      .slice(0, 30);
  });
  route("GET", "/skills/:id/versions", (id) =>
    s.all("skill").filter((r) => r.skillId === s.need(id, "skill").skillId),
  );
  for (const kind of ["topic", "task", "run", "skill", "connector"])
    route("GET", `/${kind}s/:id`, (id) => s.need(id, kind));
  route("GET", "/context/:id", (id) => s.need(id, "run").context || {});
  route("POST", "/runs/:id/cancel", (id) => {
    const r = s.need(id, "run");
    ensure(
      r.status === "running" && core.live.get(r.chat)?.id === id,
      "运行已结束",
      409,
    );
    core.active.get(r.chat)?.abort();
    return { ok: true };
  });
  route("POST", "/runs/:id/steer", (id, body) => {
    const r = s.need(id, "run");
    return core.submit(r.chat, { ...body, mode: "steer" }, "web", id);
  });
  route("POST", "/approvals/:id/decision", (id, body) => {
    const { allow, hash, expectedRevision, ...choice } = z
      .object({
        allow: z.boolean(),
        hash: z.string(),
        expectedRevision: z.number().int(),
        bind: z.boolean().optional(),
        directory: workspaceDirectory.optional(),
      })
      .strict()
      .parse(body);
    return core.decide(id, allow, hash, expectedRevision, choice);
  });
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
