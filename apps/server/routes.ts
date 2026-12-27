import { z } from "zod";
import { approvalScopes } from "../../packages/contracts/approvals.ts";
import { existsSync, createReadStream } from "node:fs";
import type { FastifyInstance } from "fastify";
import type { Suo } from "../../packages/core/index.ts";
import type { QqChannel } from "../../packages/qq/channel.ts";
import type { WeixinChannel } from "../../packages/weixin/channel.ts";
import { createApi, type Api } from "./http.ts";
import {
  conversationFeed,
  conversationList,
  conversationSearch,
  messageThread,
  taskActivity,
} from "../../packages/conversations/view.ts";
import { simulateTree, previewImport } from "../../packages/core/simulate.ts";
import { treeCommits, treeDiff } from "../../packages/behavior/versions.ts";
import { defaultProject, workspaceUsageAsync } from "../../packages/projects/index.ts";
import { inboxItem, inboxPage } from "../../packages/core/inbox.ts";
import { readProfile, writeProfile } from "../../packages/storage/profile.ts";
import { feedSubscribeInput, feedUpdateInput } from "../../packages/contracts/feed.ts";
import { apiKey } from "../../packages/storage/credentials.ts";
import { searchProviderIds } from "../../packages/contracts/web.ts";
import {
  conversationChanges,
  createConversation,
  postMessage,
  rewindMessage,
} from "../../packages/contracts/index.ts";
import { backend } from "../../packages/core/commands.ts";
import { action, slash } from "../../packages/core/commands.ts";
import { commands } from "../../packages/contracts/index.ts";
import { ensure } from "../../packages/storage/index.ts";
import { ledger } from "../../packages/memory/ledger.ts";
import { taskView } from "../../packages/tasks/index.ts";
import { sanitize } from "../../packages/conversations/index.ts";
import { resolveConversationModel } from "../../packages/context/modelSettings.ts";
import { emailConfigureInput } from "../../packages/contracts/email.ts";

interface RouteContext {
  app: FastifyInstance;
  core: Suo;
  s: Suo["s"];
  cliToken: string;
  prefix: string;
  dev: boolean;
  ui: string;
  qq: QqChannel;
  weixin: WeixinChannel;
  api?: Api;
}

const deletionInput = z.object({
  confirmed: z.boolean(),
  expectedRevision: z.number().int().optional(),
});
const readInput = z.object({ throughSeq: z.coerce.number().int().nonnegative() });
const commandInput = z.object({
  text: z.string().max(65536),
  conversationId: z.string().optional(),
  confirmed: z.boolean().optional(),
  confirmation: z
    .object({ hash: z.string(), revision: z.number() })
    .optional(),
});
const actionInput = z.object({
  conversationId: z.string().optional(),
  op: z.string().min(1),
  args: z.record(z.string(), z.unknown()).default({}),
});
const memoryQuery = z.object({
  status: z.string().optional(),
  q: z.string().optional(),
  offset: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(200).default(20),
});
const artifactUploadQuery = z.object({ conversationId: z.string().default("main") });
const approvalInput = z.object({
  allow: z.boolean(),
  hash: z.string(),
  expectedRevision: z.number().int(),
  scope: z.enum(approvalScopes).optional(),
});
const keyInput = z.object({ provider: z.string().min(1).max(180), key: apiKey });
const searchKeyInput = z.object({
  provider: z.enum(searchProviderIds),
  key: apiKey,
});
const bridgeInput = z.discriminatedUnion("op", [
  z.object({ op: z.literal("list") }),
  z.object({ op: z.literal("read"), id: z.string() }),
  z.object({ op: z.literal("call"), name: z.string(), args: z.unknown() }),
]);

export function registerRoutes({
  app,
  core,
  s,
  cliToken,
  prefix,
  dev,
  ui,
  qq,
  weixin,
  api: providedApi,
}: RouteContext) {
  const api = providedApi ?? createApi(app, { prefix, cliToken, store: s });
  const route = api.route;

  route("GET", "/health", () => ({ ok: true, web: dev || existsSync(ui) }));
  route("GET", "/shell", () => core.shell());
  route("GET", "/work", () => core.work());
  route("GET", "/calendar", () => core.calendar());
  route("GET", "/library", () => core.library());
  route("GET", "/automation", () => core.automation());
  route("GET", "/web-settings", () => core.webSettings());
  route("POST", "/assistants/refresh", () => core.runtime.installed(true));
  route("GET", "/models", () => core.runtime.availableModels());
  route("GET", "/agents", ({ query }) => {
    const parsed = z.object({ background: z.enum(["true", "false"]).optional() }).parse(query);
    return core.runtime.agents(parsed.background === "true");
  });
  route("GET", "/providers", () => core.runtime.providers());
  route("GET", "/quotas", () => core.runtime.quotas.get(false));
  route("POST", "/quotas/refresh", () => core.runtime.quotas.get(true));
  route("POST", "/providers", ({ body }) => core.runtime.save(body));
  route("POST", "/search-keys", ({ body }) => {
    const { provider, key } = searchKeyInput.parse(body);
    core.runtime.credentials.set("search." + provider, key);
    s.emit("search.updated", "", provider);
    return { ok: true };
  });
  route("POST", "/keys", ({ body }) => {
    const { provider, key } = keyInput.parse(body);
    core.runtime.setKey(provider, key);
    return { ok: true };
  });

  route("GET", "/projects/default/usage", async () => {
    const workspace = core.projects.workspace(defaultProject(s).id);
    ensure(workspace, "Default project workspace is unavailable");
    return { bytes: await workspaceUsageAsync(workspace.root) };
  });
  route("GET", "/projects", () => core.projects.list());
  route("GET", "/projects/:id", ({ id }) => core.projects.get(id));
  route("GET", "/profile/:id", ({ id }) => readProfile(s, id));
  route("PATCH", "/profile/:id", ({ id, body }) =>
    writeProfile(
      s,
      id,
      z.object({ text: z.string(), version: z.string() }).parse(body),
    ),
  );
  route("GET", "/inbox", ({ query }) => {
    const parsed = z.object({ filter: z.string().default("active"), before: z.string().optional() }).parse(query);
    return inboxPage(s, parsed.filter, parsed.before);
  });
  route("GET", "/inbox/:id", ({ id }) => inboxItem(s, id));

  route("GET", "/channels/qq", () => qq.status());
  route("POST", "/channels/qq", ({ body }) => qq.configure(body));
  route("GET", "/channels/weixin", () => weixin.status());
  route("POST", "/channels/weixin", ({ body }) => weixin.configure(body));
  route("POST", "/channels/weixin/login", () => weixin.startLogin());
  route("POST", "/channels/weixin/login/cancel", () => weixin.cancelLogin());
  route("POST", "/channels/weixin/logout", () => weixin.logout());
  route("GET", "/channels/email", () => core.email.status());
  route("POST", "/channels/email", ({ body }) =>
    core.email.configure(emailConfigureInput.parse(body)),
  );
  route("POST", "/channels/email/poll", async () => ({
    messages: await core.email.pollOnce(),
  }));
  route("GET", "/feeds", () => core.feeds.list());
  route("POST", "/feeds", ({ body }) =>
    core.feeds.subscribe(feedSubscribeInput.parse(body)),
  );
  route("PATCH", "/feeds/:id", ({ id, body }) =>
    core.feeds.update(id, feedUpdateInput.parse(body)),
  );
  route("DELETE", "/feeds/:id", ({ id }) => core.feeds.unsubscribe(id));
  route("POST", "/feeds/poll", async ({ body }) => {
    const parsed = z.object({ id: z.string().optional() }).parse(body ?? {});
    const newItems = await core.feeds.poll(parsed.id, { force: true });
    return { newItems, count: newItems.length };
  });
  route("GET", "/feeds/:id/items", ({ id, query }) => {
    const parsed = z.object({ limit: z.coerce.number().int().min(1).max(100).default(20) }).parse(query);
    return {
      items: core.feeds.readItems(id === "all" ? undefined : id, parsed.limit),
    };
  });

  route("GET", "/conversations", ({ query }) => conversationList(core, query));
  route("POST", "/conversations", async ({ body }) => {
    const parsed = createConversation.parse(body);
    if (parsed.backend) backend(core, parsed.backend);
    const conversation = await core.conversations.create(parsed);
    core.scheduleDrain();
    return {
      id: conversation.id,
      conversationId: conversation.id,
      revision: conversation.revision,
    };
  }, { status: 201 });
  route("GET", "/conversations/:id", ({ id }) => {
    const conversation = s.need(id, "conversation");
    return { ...conversation, seed: core.conversations.seed(id) ?? null };
  });
  route("GET", "/conversations/new/options", ({ query }) => {
    const parsed = z.object({ backend: z.string().optional(), model: z.string().optional() }).parse(query);
    if (!parsed.backend) return {};
    return core.runtime.options(backend(core, parsed.backend), parsed.model);
  });
  route("GET", "/conversations/:id/options", ({ id }) => {
    const conversation = s.need(id, "conversation");
    const resolved = resolveConversationModel(s.prefs(), conversation);
    if (!resolved.backend) return {};
    backend(core, resolved.backend);
    return core.runtime.options(resolved.backend, resolved.model || undefined);
  });
  route("PATCH", "/conversations/:id", ({ id, body }) => {
    const parsed = conversationChanges.parse(body);
    if ("backend" in parsed && parsed.backend) backend(core, parsed.backend);
    return sanitize(core.conversations.change(id, parsed));
  });
  route("DELETE", "/conversations/:id", ({ id, body }) => {
    const parsed = deletionInput.parse(body);
    ensure(parsed.confirmed, "删除前需要确认");
    core.conversations.remove(id, parsed.expectedRevision);
    return { ok: true };
  });
  route("POST", "/conversations/:id/read", ({ id, body }) => {
    const conversation = s.need(id, "conversation");
    const { throughSeq } = readInput.parse(body);
    const seq = Math.min(conversation.lastSeq || 0, throughSeq);
    if (seq > (conversation.read || 0)) s.patch(id, { read: seq });
    return { ok: true };
  });
  route("GET", "/conversations/:id/queue", ({ id }) =>
    s.queue().filter((message) => message.conversationId === id),
  );
  route("GET", "/conversations/:id/messages", ({ id, query }) => {
    const parsed = z.object({
      beforeSeq: z.coerce.number().int().positive().optional(),
      limit: z.coerce.number().int().min(1).max(250).optional(),
    }).parse(query);
    return conversationFeed(core, id, parsed);
  });
  route("POST", "/conversations/:id/messages", ({ id, body, cli }) => {
    const parsed = postMessage.parse(body);
    return core.submit(id, parsed, cli ? "cli" : "web");
  }, { status: 202 });
  route("POST", "/conversations/:id/rewind", async ({ id, body }) => {
    const parsed = rewindMessage.parse(body);
    const result = await core.conversations.rewind(id, parsed);
    if (result.messageId) core.scheduleDrain();
    return result;
  });
  route("GET", "/messages/:id", ({ id }) => messageThread(s, id));
  route("GET", "/search", ({ query }) => conversationSearch(s, query));

  route("GET", "/commands", () => commands);
  route("POST", "/commands", ({ body, cli }) => {
    const parsed = commandInput.parse(body);
    const text = parsed.text.trim();
    return slash(
      core,
      parsed.conversationId || "main",
      text,
      parsed.confirmed,
      parsed.confirmation,
      cli ? "cli" : "web",
    );
  });
  route("POST", "/actions", async ({ body }) => {
    const parsed = actionInput.parse(body);
    const result = await action(
      core,
      parsed.conversationId || "main",
      parsed.op,
      parsed.args,
    );
    core.scheduleDrain();
    return result;
  });

  route("GET", "/learning/:id", ({ id }) => {
    s.need(id, "conversation");
    return s.all("learningReport", id, 30);
  });
  route("GET", "/maintenance", () => core.maintenance.status());
  route("POST", "/maintenance/stop", ({ body }) => {
    const { id } = z
      .strictObject({ id: z.string().trim().min(1).optional() })
      .parse(body);
    return { stopped: core.maintenance.stop(id) };
  });
  route("GET", "/memory/:id/index", ({ id }) => core.memory.catalog(id));
  route("GET", "/memory/:id", ({ id, query }) => {
    const parsed = memoryQuery.parse(query);
    return core.memory.page(id, {
      status: parsed.status,
      query: parsed.q,
      offset: parsed.offset,
      limit: parsed.limit,
    });
  });
  route("GET", "/memory/:id/ledger", ({ id }) =>
    ledger(core.memory, id, core.tree.rules()),
  );

  route("GET", "/tree", () => core.tree.overview());
  route("GET", "/tree/commits", ({ query }) => {
    const offset = z.coerce.number().int().nonnegative().parse(query.offset ?? 0);
    return treeCommits(s, offset);
  });
  route("GET", "/tree/commits/:id", ({ id }) => treeDiff(s, id));
  route("POST", "/tree/import-preview", ({ body }) => previewImport(core, body));
  route("POST", "/tree/simulate", ({ body }) => simulateTree(core, body));
  route("GET", "/tree/history", () => s.all("execution", undefined, 100));
  route("GET", "/skills/:id/evidence", ({ id }) => {
    s.need(id, "skill");
    return s.skillEvidence(id, 30);
  });
  route("GET", "/skills/:id/versions", ({ id }) =>
    [...((s.need(id, "skill").versions as unknown[] | undefined) ?? [])].sort(
      (left, right) =>
        Number((right as { version?: number }).version) -
        Number((left as { version?: number }).version),
    ),
  );
  for (const kind of ["task", "run", "skill", "approval"] as const)
    route("GET", `/${kind}s/:id`, ({ id }) => s.need(id, kind));
  route("GET", "/tasks/:id/activity", ({ id }) => taskActivity(s, id));
  route("GET", "/tasks/:id/view", ({ id }) =>
    taskView(s.need(id, "task"), s.prefs().timezone),
  );
  route("GET", "/connectors/:id", ({ id }) => core.mcp.detail(id));
  route("POST", "/connectors/:id/oauth/start", ({ id, req }) => {
    const port = req.socket.localPort;
    const redirectUri = `http://127.0.0.1:${port}/oauth/mcp/callback`;
    return core.mcp.startOAuth(id, redirectUri);
  });
  route("GET", "/context/:id", ({ id }) => s.need(id, "run").context || {});
  route("POST", "/runs/:id/cancel", ({ id }) => {
    const run = s.need(id, "run");
    core.stopTurn(String(run.conversationId), id);
    return { ok: true };
  });
  route("POST", "/runs/:id/steer", ({ id, body }) => {
    const run = s.need(id, "run");
    const parsed = postMessage.parse({
      ...(body && typeof body === "object" && !Array.isArray(body) ? body : {}),
      mode: "steer",
    });
    return core.submit(String(run.conversationId), parsed, "web", id);
  });
  route("POST", "/approvals/:id/decision", ({ id, body }) => {
    const parsed = approvalInput.parse(body);
    return core.decide(
      id,
      parsed.allow,
      parsed.hash,
      parsed.expectedRevision,
      { scope: parsed.scope },
    );
  });

  route("POST", "/artifacts", async ({ query, req }) => {
    const { conversationId } = artifactUploadQuery.parse(query);
    s.need(conversationId, "conversation");
    const data = await req.file();
    ensure(data, "没有上传文件");
    return core.conversations.file(
      conversationId,
      data.filename,
      await data.toBuffer(),
    );
  }, { idempotent: false, status: 201 });
  route("GET", "/artifacts/:id/versions/:version", ({ id, req, reply }) => {
    const version = (req.params as { version?: string }).version;
    ensure(version === "1", "版本不存在", 404);
    const file = s.need(id, "file");
    const filePath = core.conversations.path(file.id);
    ensure(existsSync(filePath), "文件不存在或已移除", 404);
    reply.type("application/octet-stream").header(
      "Content-Disposition",
      `attachment; filename*=UTF-8''${encodeURIComponent(file.title)}`,
    );
    const stream = createReadStream(filePath);
    stream.on("error", () => {
      if (!reply.raw.headersSent) reply.code(404).send({ message: "文件读取失败" });
      else reply.raw.destroy();
    });
    return reply.send(stream);
  });

  route("POST", "/bridge", async ({ req, body, reply }) => {
    const token = req.headers.authorization?.replace(/^Bearer /, "") || "";
    const tools = core.runtime.bridges.get(token);
    ensure(tools, "Authorization expired", 403);
    const listedTools = () =>
      Object.entries(tools)
        .filter(([, tool]) => tool.listed)
        .map(([name, tool]) => ({
          name,
          description: tool.description,
          schema: tool.parameters,
        }));
    const setDigestHeader = () => {
      const names = Object.entries(tools)
        .filter(([, tool]) => tool.listed)
        .map(([name]) => name)
        .sort()
        .join(",");
      reply.header("x-suo-tools-digest", names);
    };
    const parsed = bridgeInput.parse(body);
    if (parsed.op === "list") {
      setDigestHeader();
      return {
        tools: listedTools(),
        resources: [
          { id: "status", title: "Current execution status", uri: "status://current" },
        ],
      };
    }
    if (parsed.op === "read" && parsed.id === "status") {
      setDigestHeader();
      return tools.status_get.call({});
    }
    ensure(
      parsed.op === "call" && Object.hasOwn(tools, parsed.name),
      "Tool unavailable",
      403,
    );
    const output = await tools[parsed.name].call(parsed.args);
    setDigestHeader();
    return output;
  }, { auth: "bridge" });
}
