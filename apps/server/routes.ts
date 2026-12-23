import { learningFacts } from "../../packages/learning/schedule.ts";
import { validateSkills } from "../../packages/behavior/skillNodes.ts";
import {
  activityFor,
  activityId,
  taskActivity,
} from "../../packages/core/activity.ts";
import {
  defaultProject,
  workspaceUsage,
} from "../../packages/projects/index.ts";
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
import { sanitize } from "../../packages/conversations/index.ts";
import { contextUsage } from "../../packages/context/usage.ts";
import { resolveConversationModel } from "../../packages/context/modelSettings.ts";
import { transport } from "../../packages/runtimes/capabilities.ts";
import { apiKey } from "../../packages/storage/credentials.ts";
import { ledger } from "../../packages/memory/ledger.ts";
import { taskView } from "../../packages/tasks/index.ts";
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
  type Handler = (
    id: string,
    args: Record<string, any>,
    query: Record<string, any>,
    cli: boolean,
  ) => unknown;
  function route(
    method: "GET" | "POST" | "PATCH" | "DELETE",
    path: string,
    fn: Handler,
  ) {
    app.route({
      method,
      url: prefix + path,
      handler: async (req, res) => {
        const id = (req.params as { id?: string })?.id ?? "";
        const args = (req.body as Record<string, any>) || {};
        const query = (req.query as Record<string, any>) || {};
        const key = req.headers["idempotency-key"];
        const cli = req.headers.authorization === `Bearer ${cliToken}`;
        const response = async () => fn(id, args, query, cli);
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
          .get("op:" + key) as
          | { hash: string; response: string }
          | undefined;
        if (cached) {
          ensure(cached.hash === hash, "请求编号冲突", 409);
          return JSON.parse(cached.response);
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
  route("GET", "/projects/default/usage", () => {
    const workspace = core.projects.workspace(defaultProject(s).id);
    ensure(workspace, "Default project workspace is unavailable");
    return { bytes: workspaceUsage(workspace.root) };
  });
  route("GET", "/profile/:id", (id) => readProfile(s, id));
  route("PATCH", "/profile/:id", (id, body) =>
    writeProfile(
      s,
      id,
      z.object({ text: z.string(), version: z.string() }).parse(body),
    ),
  );
  route("GET", "/inbox", (_, __, query) =>
    inboxPage(s, query.filter, query.before),
  );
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
  route("GET", "/feeds/:id/items", (id, _, query) => ({
    items: core.feeds.readItems(
      id === "all" ? undefined : id,
      Number(query.limit || 20),
    ),
  }));
  route("GET", "/projects", () => core.projects.list());
  route("GET", "/projects/:id", (id) => core.projects.get(id));
  route("GET", "/conversations", (_, __, query) => {
    const ids = query.q
      ? s.search(String(query.q), undefined, 200).map((m) => m.conversationId)
      : [];
    return core
      .shell()
      .conversations.filter(
        (conversation) =>
          !!conversation.archived === (query.archived === "true") &&
          (!query.parentId || conversation.parentId === query.parentId) &&
          (!query.projectId || conversation.projectId === query.projectId) &&
          (!query.q ||
            conversation.title.includes(String(query.q)) ||
            ids.includes(conversation.id)),
      );
  });
  route("POST", "/conversations", (_, body) => {
    if (body.backend) backend(core, body.backend);
    const conversation = core.conversations.new(body);
    core.scheduleDrain();
    return {
      id: conversation.id,
      conversationId: conversation.id,
      revision: conversation.revision,
    };
  });
  route("GET", "/conversations/:id", (id) => {
    const conversation = s.need(id, "conversation");
    return {
      ...conversation,
      seed: core.conversations.seed(id) ?? null,
    };
  });
  route("GET", "/conversations/new/options", (_id, _body, query) => {
    if (!query.backend) return {};
    return core.runtime.options(
      backend(core, String(query.backend)),
      query.model || undefined,
    );
  });
  route("GET", "/conversations/:id/options", (id) => {
    const conversation = s.need(id, "conversation");
    const resolved = resolveConversationModel(s.prefs(), conversation);
    if (!resolved.backend) return {};
    backend(core, resolved.backend);
    return core.runtime.options(
      resolved.backend,
      resolved.model || undefined,
    );
  });
  route("PATCH", "/conversations/:id", (id, args) => {
    if (args.backend) backend(core, args.backend);
    return sanitize(core.conversations.change(id, args));
  });
  route("DELETE", "/conversations/:id", (id, args) => {
    ensure(args.confirmed, "删除前需要确认");
    core.conversations.remove(id, args.expectedRevision);
    return { ok: true };
  });
  route("POST", "/conversations/:id/read", (id, args) => {
    const conversation = s.need(id, "conversation");
    const seq = Math.min(conversation.lastSeq || 0, Number(args.throughSeq));
    if (seq > (conversation.read || 0)) s.patch(id, { read: seq });
    return { ok: true };
  });
  route("GET", "/conversations/:id/queue", (id) =>
    s.queue().filter((message) => message.conversationId === id),
  );
  route("GET", "/conversations/:id/messages", (id, _body, query) => {
    const conversation = s.need(id, "conversation");
    const messages = s.messages(
      id,
      Number(query.beforeSeq) || undefined,
      Math.min(250, Math.max(1, Number(query.limit) || 100)),
    );
    const live = core.live.get(id);
    const turns = activityFor(s, id, messages, live?.id);
    const resolved = resolveConversationModel(s.prefs(), conversation);
    const activeBackend = resolved.backend;
    const external =
      !!activeBackend && transport(activeBackend) === "acp";
    let contextWindow: number | undefined;
    try {
      contextWindow = core.runtime.window(activeBackend);
    } catch {
      contextWindow = undefined;
    }
    return {
      messages: messages.map((row) => ({
        ...row,
        reference: core.conversations.reference(row),
        activity: turns.get(activityId(row) ?? ""),
      })),
      live: live ? { ...live, activity: turns.get(live.id) } : null,
      context: contextUsage(s, id, {
        window: contextWindow,
        external,
        model: resolved.model,
      }),
      cursor: s.cursor(),
      historyRevision: conversation.historyRevision || 0,
      revision: conversation.revision,
    };
  });
  route("POST", "/conversations/:id/messages", (id, body, _query, cli) => {
    ensure(!cli || id === "main", "CLI 只连接主对话");
    return core.submit(id, body, cli ? "cli" : "web");
  });
  route("POST", "/conversations/:id/rewind", (id, body, _query, cli) => {
    ensure(!cli, "请在网页中修改对话", 403);
    const result = core.conversations.rewind(id, body);
    if (result.messageId) core.scheduleDrain();
    return result;
  });
  route("GET", "/messages/:id", (id) => {
    const message = s.msg(id);
    const run = s
      .all("run", message.conversationId)
      .find((item) => item.messageId === id);
    return {
      msg: message,
      run,
      response: run?.response
        ? (s.findMessage(String(run.response)) ?? null)
        : null,
      approval:
        run?.status === "running"
          ? s
              .all("approval", message.conversationId, 100)
              .find(
                (approval) =>
                  approval.status === "pending" &&
                  approval.details?.runId === run.id,
              )
          : undefined,
    };
  });
  route("GET", "/search", (_, _body, query) =>
    s.search(
      String(query.q || "").slice(0, 200),
      query.conversationId ? String(query.conversationId) : undefined,
    ),
  );
  route("GET", "/commands", () => commands);
  route("POST", "/commands", (_, body, _query, cli) => {
    ensure(!cli || !String(body.text).trim().startsWith("/chat"), "对话管理请使用 Web");
    return slash(
      core,
      cli ? "main" : String(body.conversationId || "main"),
      String(body.text || ""),
      body.confirmed,
      body.confirmation,
    );
  });
  route("POST", "/actions", async (_, body) => {
    const result = await action(
      core,
      String(body.conversationId || "main"),
      String(body.op || ""),
      body.args || {},
    );
    core.scheduleDrain();
    return result;
  });
  route("GET", "/learning/:id", (id) => {
    s.need(id, "conversation");
    return s.all("learningReport", id, 30);
  });
  route("GET", "/memory/:id/index", (id) => core.memory.catalog(id));
  route("GET", "/memory/:id", (id, _, query) =>
    core.memory.page(id, {
      status: query.status,
      query: query.q,
      offset: Number(query.offset || 0),
      limit: Number(query.limit || 20),
    }),
  );
  route("GET", "/memory/:id/ledger", (conversationId) =>
    ledger(core.memory, conversationId, core.tree.rules()),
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
    const { conversationId, phase, on, facts } = z
      .object({
        conversationId: z.string(),
        phase: z.enum([...phaseIds, "approval"]),
        on: z.string().min(1),
        facts: z.record(z.string(), z.unknown()),
      })
      .parse(args);
    const now = typeof facts.now === "number" ? facts.now : Date.now();
    const defaults =
      phase === "event" && on === "clock.tick"
        ? learningFacts(core, now)
        : {};
    const { run } = program(
      core.tree,
      phase,
      on,
      conversationId,
      {
        ...blackboard(s, conversationId, now, core.live.has(conversationId)),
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
      .filter((row) => row.skill === id)
      .sort((left, right) => right.created - left.created)
      .slice(0, 30);
  });
  route("GET", "/skills/:id/versions", (id) =>
    [...(s.need(id, "skill").versions ?? [])].sort(
      (left: any, right: any) => right.version - left.version,
    ),
  );
  for (const kind of ["task", "run", "skill", "approval"])
    route("GET", `/${kind}s/:id`, (id) => s.need(id, kind));
  route("GET", "/tasks/:id/activity", (id) => taskActivity(s, id));
  route("GET", "/tasks/:id/view", (id) =>
    taskView(s.need(id, "task"), s.prefs().timezone),
  );
  route("GET", "/connectors/:id", (id) => core.mcp.detail(id));
  app.post(prefix + "/connectors/:id/oauth/start", async (req: any) => {
    const host = req.headers.host;
    const redirectUri = `http://${host}/oauth/mcp/callback`;
    return core.mcp.startOAuth(req.params.id, redirectUri);
  });
  route("GET", "/context/:id", (id) => s.need(id, "run").context || {});
  route("POST", "/runs/:id/cancel", (id) => {
    const run = s.need(id, "run");
    core.stopTurn(String(run.conversationId), id);
    return { ok: true };
  });
  route("POST", "/runs/:id/steer", (id, body) => {
    const run = s.need(id, "run");
    return core.submit(
      String(run.conversationId),
      { ...body, mode: "steer" },
      "web",
      id,
    );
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
