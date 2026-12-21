import { learningFacts } from "../../packages/learning/schedule.ts";
import {
  projectWorkspace,
  verifyWorkspace,
} from "../../packages/permissions/projects.ts";
import { validateSkills } from "../../packages/behavior/skillNodes.ts";
import {
  activityFor,
  activityId,
  taskActivity,
} from "../../packages/core/activity.ts";
import {
  defaultProject,
  workspaceUsage,
} from "../../packages/permissions/defaultProject.ts";
import { treeCommits, treeDiff } from "../../packages/behavior/versions.ts";
import { program } from "../../packages/behavior/program.ts";
import {
  ruleSchema,
  validateTree,
  type Node,
} from "../../packages/behavior/evaluator.ts";
import { blackboard } from "../../packages/autonomy/index.ts";
import { phaseIds } from "../../packages/contracts/behavior.ts";
import { inboxItem, inboxPage } from "../../packages/core/inbox.ts";
import { readProfile, writeProfile } from "../../packages/storage/profile.ts";
import { searchService } from "../../packages/tools/web.ts";
import { z } from "zod";
import { existsSync } from "node:fs";
import type { Suo } from "../../packages/core/index.ts";
import { action, slash, backend } from "../../packages/core/commands.ts";
import { ensure, digest } from "../../packages/storage/index.ts";
import {
  commands,
  workspaceDirectory,
} from "../../packages/contracts/index.ts";
import {
  feedSubscribeInput,
  feedUpdateInput,
} from "../../packages/contracts/feed.ts";
import { sanitize } from "../../packages/context/index.ts";
import { contextUsage } from "../../packages/context/usage.ts";
import { resolveChatModel } from "../../packages/context/modelSettings.ts";
import { transport } from "../../packages/runtimes/capabilities.ts";
import { apiKey } from "../../packages/storage/credentials.ts";
import { ledger } from "../../packages/memory/ledger.ts";
import type { FastifyInstance } from "fastify";
import type { QqChannel } from "./qq-channel.ts";

interface RouteContext {
  app: FastifyInstance;
  core: Suo;
  s: Suo["s"];
  cliToken: string;
  prefix: string;
  dev: boolean;
  ui: string;
  qq: QqChannel;
}

/** 注册页面使用的全部 JSON 接口与幂等请求处理。 */
export function registerRoutes({
  app,
  core,
  s,
  cliToken,
  prefix,
  dev,
  ui,
  qq,
}: RouteContext) {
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
          s.once("op:" + key, [method, req.url, args], () => data ?? null);
          return data;
        } finally {
          pending.delete(key);
        }
      },
    });
  }
  const pending = new Set<string>();
  route("GET", "/projects/default/usage", () => ({
    bytes: workspaceUsage(
      verifyWorkspace(s, "main", projectWorkspace(defaultProject(s))!),
    ),
  }));
  route("GET", "/profile/:id", (id) => readProfile(s, id));
  route("PATCH", "/profile/:id", (id, body) => writeProfile(s, id, body));
  route("GET", "/inbox", (_, __, q) => inboxPage(s, q.filter, q.before));
  route("GET", "/inbox/:id", (id) => inboxItem(s, id));
  route("GET", "/shell", () => core.shell());
  route("GET", "/work", () => core.work());
  route("GET", "/calendar", () => core.calendar());
  route("GET", "/library", () => core.library());
  route("GET", "/automation", () => core.automation());
  route("GET", "/web-settings", () => core.webSettings());
  route("POST", "/assistants/refresh", () => core.runtime.installed(true));
  route("GET", "/health", () => ({ ok: true, web: dev || existsSync(ui) }));
  route("GET", "/models", () => core.runtime.availableModels());
  route("GET", "/agents", (_, __, query) =>
    core.runtime.agents(query.background === "true"),
  );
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
  route("GET", "/channels/qq", () => qq.status());
  route("POST", "/channels/qq", async (_, body) => qq.configure(body));
  route("GET", "/channels/email", () => core.email.status());
  route("POST", "/channels/email", async (_, body) =>
    core.email.configure(body),
  );
  route("POST", "/channels/email/poll", async () => ({
    messages: await core.email.pollOnce(),
  }));
  route("GET", "/feeds", () => core.feeds.list());
  route("POST", "/feeds", async (_, body) =>
    core.feeds.subscribe(feedSubscribeInput.parse(body)),
  );
  route("PATCH", "/feeds/:id", (id, body) =>
    core.feeds.update(id, feedUpdateInput.parse(body)),
  );
  route("DELETE", "/feeds/:id", (id) => core.feeds.unsubscribe(id));
  route("POST", "/feeds/poll", async (_, body) => {
    const newItems = await core.feeds.poll(body.id, { force: true });
    return { newItems, count: newItems.length };
  });
  route("GET", "/feeds/:id/items", (id, _, q) => ({
    items: core.feeds.readItems(
      id === "all" ? undefined : id,
      Number(q.limit || 20),
    ),
  }));
  route("GET", "/conversations", (_, _body, q) => {
    const ids = q.q ? s.search(q.q, undefined, 200).map((m) => m.chat) : [];
    return core
      .shell()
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
    core.scheduleDrain();
    return { id: c.id, conversationId: c.id, revision: c.revision };
  });
  route("GET", "/conversations/:id", (id) => s.need(id, "chat"));
  route("POST", "/conversations/:id/project", (id, args) =>
    sanitize(core.chats.chooseProject(id, args)),
  );
  route("GET", "/conversations/new/options", (_id, _body, q) => {
    if (!q.backend) return {};
    return core.runtime.options(backend(core, q.backend), q.model || undefined);
  });
  route("GET", "/conversations/:id/options", (id) => {
    const chat = s.need(id, "chat");
    const resolved = resolveChatModel(s.prefs(), chat);
    if (!resolved.backend) return {};
    backend(core, resolved.backend);
    return core.runtime.options(resolved.backend, resolved.model || undefined);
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
    );
    const live = core.live.get(id);
    const turns = activityFor(s, id, messages, live?.id);
    const resolved = resolveChatModel(s.prefs(), c);
    const activeBackend = resolved.backend;
    const external = !!activeBackend && transport(activeBackend) === "acp";
    let contextWindow: number | undefined;
    try {
      contextWindow = core.runtime.window(activeBackend);
    } catch {}
    return {
      messages: messages.map((row) => ({
        ...row,
        reference: core.chats.reference(row),
        activity: turns.get(activityId(row) ?? ""),
      })),
      live: live ? { ...live, activity: turns.get(live.id) } : null,
      context: contextUsage(s, id, {
        window: contextWindow,
        external,
        model: resolved.model,
      }),
      cursor: s.cursor(),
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
    if (result.messageId) core.scheduleDrain();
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
    core.scheduleDrain();
    return result;
  });
  route("GET", "/learning/:id", (id) => {
    s.need(id, "chat");
    return s.all("learningReport", id, 30);
  });
  route("GET", "/memory/:id/index", (id) => core.memory.catalog(id));
  route("GET", "/memory/:id", (id, _, q) =>
    core.memory.page(id, {
      status: q.status,
      query: q.q,
      offset: Number(q.offset || 0),
      limit: Number(q.limit || 20),
    }),
  );
  route("GET", "/memory/:id/ledger", (chat) =>
    ledger(core.memory, chat, core.tree.rules()),
  );
  route("GET", "/tree", () => core.tree.overview());
  route("GET", "/tree/commits", (_, __, query) => {
    const offset = z.coerce
      .number()
      .int()
      .nonnegative()
      .parse(query.offset ?? 0);
    return treeCommits(s.home, offset);
  });
  route("GET", "/tree/commits/:id", (id) => treeDiff(s.home, id));
  route("POST", "/tree/import-preview", (_id, args) => {
    const { branches } = z
      .object({
        branches: z
          .array(
            z.object({
              title: z.string().trim().min(1).max(120),
              spec: ruleSchema,
            }),
          )
          .min(1),
      })
      .parse(args);
    return branches.map(({ title, spec }) => {
      validateTree(spec.root as Node, spec.phase);
      validateSkills(s, spec.root as Node);
      return { title, spec };
    });
  });
  route("POST", "/tree/simulate", (_id, args) => {
    const { chat, phase, on, facts } = z
      .object({
        chat: z.string(),
        phase: z.enum([...phaseIds, "approval"]),
        on: z.string().min(1),
        facts: z.record(z.string(), z.unknown()),
      })
      .parse(args);
    const now = typeof facts.now === "number" ? facts.now : Date.now();
    const defaults =
      phase === "event" && on === "clock.tick" ? learningFacts(core, now) : {};
    const { run } = program(
      core.tree,
      phase,
      on,
      chat,
      {
        ...blackboard(s, chat, now, core.live.has(chat)),
        ...defaults,
        ...facts,
      },
      false,
    );
    run.tick();
    return run.trace().map(({ path, status, missing }) => ({
      path,
      status: missing ? "unknown" : status,
      text: run.frames.get(path)?.action?.text,
    }));
  });
  route("GET", "/tree/history", () => s.all("execution", undefined, 100));
  route("GET", "/skills/:id/evidence", (id) => {
    s.need(id, "skill");
    return [...s.all("skillRun"), ...s.all("skillTest")]
      .filter((r) => r.skill === id)
      .sort((left, right) => right.created - left.created)
      .slice(0, 30);
  });
  route("GET", "/skills/:id/versions", (id) =>
    s.all("skill").filter((r) => r.skillId === s.need(id, "skill").skillId),
  );
  for (const kind of ["task", "run", "skill", "approval"])
    route("GET", `/${kind}s/:id`, (id) => s.need(id, kind));
  route("GET", "/connectors/:id", (id) => core.mcp.detail(id));
  app.post(prefix + "/connectors/:id/oauth/start", async (req: any) => {
    const host = req.headers.host;
    const redirectUri = `http://${host}/oauth/mcp/callback`;
    return core.mcp.startOAuth(req.params.id, redirectUri);
  });
  route("GET", "/tasks/:id/activity", (id) => taskActivity(s, id));
  route("GET", "/context/:id", (id) => s.need(id, "run").context || {});
  route("POST", "/runs/:id/cancel", (id) => {
    const r = s.need(id, "run");
    core.stopTurn(r.chat, id);
    return { ok: true };
  });
  route("POST", "/runs/:id/steer", (id, body) => {
    const r = s.need(id, "run");
    return core.submit(r.chat, { ...body, mode: "steer" }, "web", id);
  });
  route("POST", "/approvals/:id/decision", (id, body) => {
    const { allow, hash, expectedRevision, persist } = z
      .object({
        allow: z.boolean(),
        hash: z.string(),
        expectedRevision: z.number().int(),
        persist: z.boolean().optional(),
      })
      .strict()
      .parse(body);
    return core.decide(id, allow, hash, expectedRevision, { persist });
  });
}
