import { applicationEffect, type Effect } from "../permissions/effects.ts";
import { invokeMcp } from "../permissions/actions.ts";
import { finishAction } from "../events/outcomes.ts";
import type { Budget } from "../core/budget.ts";
import { conversationTools } from "./conversation.ts";
import { repetition } from "../core/repetition.ts";
import { CodeMode } from "./code.ts";
import { workspaceAccessTools } from "./access.ts";
import type { WorkspacePlan } from "../permissions/workspace.ts";
import {
  runPermission,
  type ActionGrant,
  type ActionPolicy,
} from "../permissions/mode.ts";
import { isReadOnly } from "../contracts/permissions.ts";
import { webFetch, webPolicy } from "./web.ts";
import { browserTool } from "./browser.ts";
import { z } from "zod";
import type { Life } from "../core/life.ts";
import { ensure } from "../storage/index.ts";
import type { Item } from "../contracts/index.ts";
export type Tool = {
  listed: boolean;
  description: string;
  readonly parameters: ReturnType<typeof z.toJSONSchema<z.ZodObject>>;
  call: (input: unknown, cell?: AbortSignal) => Promise<any>;
};
export type Tools = Record<string, Tool>;
export const text = z.string().min(1).max(16000),
  id = z.string().max(100),
  obj = z.record(z.string(), z.any());
export type Expose = (
  name: string,
  description: string,
  shape: z.ZodRawShape,
  fn: (args: any, signal: AbortSignal, grant: ActionGrant) => any,
  policy?: Pick<ActionPolicy, "external" | "shell"> & {
    read?: boolean;
    effect?: Effect | ((args: any) => Effect);
    workspace?: (args: any) => WorkspacePlan | undefined;
    approval?: string | ((args: any) => string | undefined);
    directory?: string;
  },
) => void;
export type ToolScope = {
  budget?: Budget;
  worker?: Item;
  limited?: boolean;
  readOnly?: boolean;
  backend?: string;
};
// Expose the frequent actions up front. Pi declares discovered tools on its
// next model request without recreating the agent or losing the transcript.
const primary = new Set([
  "tool_search",
  "code_mode",
  "web_search",
  "web_fetch",
  "browser",
  "read",
  "write",
  "edit",
  "ls",
  "find",
  "grep",
  "bash",
  "process",
  "time_get",
  "status_get",
  "artifact_get",
  "artifact_create",
  "task_create",
  "workspace_request",
  "history_search",
  "memory_search",
  "schedule_create",
  "tree_evolve",
  "result_submit",
  "input_request",
  "progress_report",
]);

export function registry(
  work: Life,
  chat: string,
  runId: string,
  signal: AbortSignal,
  scope: ToolScope = {},
) {
  const { s, chats } = work;
  const { worker, limited = false } = scope;
  const conversation = s.need(chat, "chat");
  const readOnly =
    scope.readOnly ?? (!worker && isReadOnly(conversation.permission));
  const backend =
    scope.backend ||
    worker?.backend ||
    conversation.backend ||
    s.prefs()["agent.default"];
  const pi = !backend || backend.startsWith("pi/");
  const permission = runPermission(s, conversation, backend, worker);
  const planning = readOnly && permission() === "plan";
  const tools: Tools = Object.create(null);
  const direct = repetition(),
    nested = repetition();
  const own = (id: string, kind: string) => {
    const row = s.need(id, kind);
    ensure(
      kind === "rule" ? work.tree.visible(row, chat) : row.chat === chat,
      "不在当前聊天范围",
      403,
    );
    return row;
  };
  const expose: Expose = (name, description, shape, fn, policy = {}) => {
    if (readOnly && !policy.read && !(planning && policy.shell)) return;
    ensure(!tools[name], `重复的工具名称 ${name}`);
    const schema = z.object(shape).strict();
    let parameters: Tool["parameters"] | undefined;
    tools[name] = {
      listed: !pi || primary.has(name),
      description,
      get parameters() {
        return (parameters ??= z.toJSONSchema(schema, {
          target: "draft-7",
          io: "input",
        }));
      },
      call: async (input, cell) => {
        const active = cell ? AbortSignal.any([signal, cell]) : signal;
        active.throwIfAborted();
        const args = schema.parse(input);
        scope.budget?.tool();
        const details = {
          args: policy.external ? args.arguments : args,
          runId,
          taskId: worker?.id,
          directory: policy.directory,
          source: cell ? "code_mode" : pi ? "pi" : "acp",
        };
        const op = s.put("operation", {
          chat,
          title: name,
          runId,
          status: "running",
          source: details.source,
          repeated: (cell ? nested : direct)({
            name,
            args:
              name === "code_mode" && typeof args.code === "string"
                ? args.code.trim()
                : args,
          }),
          readOnly: !!policy.read,
          publish: !readOnly && !limited,
        });
        try {
          const approval =
            typeof policy.approval === "function"
              ? policy.approval(args)
              : policy.approval;
          const effect =
            typeof policy.effect === "function"
              ? policy.effect(args)
              : policy.effect;
          const grant = await work.checkAction(chat, name, details, active, {
            workspace: policy.workspace?.(args),
            external: policy.external,
            effect,
            shell: policy.shell,
            mode: planning
              ? "plan"
              : !limited && !readOnly
                ? permission()
                : undefined,
            approval,
          });
          active.throwIfAborted();
          const output = await fn(args, active, grant);
          if (policy.external) {
            const request = { ...details, ...output, name, effect };
            if (!grant.external) return work.requestMcp(op, request, cell);
            return JSON.parse(await invokeMcp(work, op, request));
          }
          finishAction(s, op, "completed");
          if (!readOnly && !limited) await work.afterAction(chat, op.id, name);
          return output === undefined ? { ok: true } : output;
        } catch (e) {
          const row = s.get(op.id);
          if (row?.status === "running" && !row.approval)
            finishAction(
              s,
              op,
              active.aborted
                ? "cancelled"
                : (e as { statusCode?: number })?.statusCode === 403
                  ? "denied"
                  : "failed",
            );
          throw e;
        }
      },
    };
  };
  expose(
    "tool_search",
    "按名称或用途检索获授权的工具及参数。命中的工具可以在下一步直接调用。",
    {
      query: z.string().trim().max(128).default(""),
      offset: z.number().int().nonnegative().default(0),
    },
    (a) => {
      const q = (pi ? a.query : a.query.replace(/^suo_/, "")).toLowerCase();
      const matches = Object.keys(tools)
        .filter((name) =>
          (name + " " + tools[name].description).toLowerCase().includes(q),
        )
        .sort(
          (a, b) => Number(b === q) - Number(a === q) || a.localeCompare(b),
        );
      const page = matches.slice(a.offset, a.offset + 6);
      for (const name of page) tools[name].listed = true;
      return {
        total: matches.length,
        items: page.map((name) => ({
          name: pi ? name : "suo_" + name,
          description: tools[name].description,
          parameters: tools[name].parameters,
        })),
      };
    },
    { read: true },
  );
  if (!limited) {
    if (pi) {
      const code = new CodeMode();
      expose(
        "code_mode",
        "在隔离的 JavaScript 环境执行异步函数体，可访问 tools 与 state。用 return 返回 JSON，state 保留本轮各次调用间的 JSON 数据。用 await tools.name({...}) 调用已授权工具（可用 tool_search 查找），最多同时执行 6 个调用。",
        { code: z.string().min(1).max(64000) },
        (a, active) => code.run(a.code, tools, active),
        { read: true },
      );
    }
    workspaceAccessTools(
      work,
      chat,
      runId,
      signal,
      tools,
      expose,
      readOnly,
      worker,
      planning,
    );
    const web = () => webPolicy(s.prefs(), backend, worker?.access.web);
    if (web().search === "suo")
      expose(
        "web_search",
        "搜索公开网页，返回标题、网址、摘要和来源。需要核实时用 web_fetch 阅读原文。",
        {
          query: z.string().trim().min(1).max(400),
          count: z.number().int().min(1).max(10).default(5),
        },
        (a, active) => {
          ensure(web().search === "suo", "搜索授权已改变", 403);
          return work.search.query(
            s.prefs()["search.provider"],
            a.query,
            a.count,
            active,
          );
        },
        { read: true },
      );
    if (web().fetch)
      expose(
        "web_fetch",
        "提取公开 HTTP(S) 网页的正文和链接，offset 读取后续内容。",
        {
          url: z.string().max(4096),
          offset: z.number().int().nonnegative().default(0),
        },
        (a, active) => {
          ensure(web().fetch, "网页读取已停用", 403);
          return webFetch(a.url, a.offset, active);
        },
        { read: true },
      );
    if (web().browser === "suo")
      browserTool(
        expose,
        signal,
        !readOnly && !worker,
        () => web().browser === "suo",
      );
  }
  expose(
    "time_get",
    "当前时间和时区",
    {},
    () => ({
      now: new Date().toISOString(),
      timezone: s.prefs().timezone,
    }),
    { read: true },
  );
  expose(
    "status_get",
    "当前聊天与执行状态",
    {},
    () => ({
      chat,
      task: worker?.id,
      runId,
    }),
    { read: true },
  );
  expose(
    "artifact_create",
    "交付 UTF-8 文本、Markdown 或 CSV 文件",
    { title: text, content: z.string().max(200000) },
    (a) => {
      const file = chats.file(chat, a.title, Buffer.from(a.content), true);
      s.patch(file.id, { runId });
      return { id: file.id, title: file.title };
    },
  );
  expose(
    "artifact_get",
    "按偏移读取分配的文本附件",
    { id, offset: z.number().int().nonnegative().default(0) },
    (a) => {
      ensure(
        !worker || worker.files.includes(a.id) || s.get(a.id)?.runId === runId,
        "不在任务范围",
      );
      const data = chats.readFile(a.id, chat);
      const end = a.offset + 16000;
      return {
        content: data.slice(a.offset, end),
        nextOffset: data.length > end ? end : null,
      };
    },
    { read: true },
  );
  if (worker) {
    expose(
      "progress_report",
      "报告任务进度，可记录恢复时需要的下一步",
      { progress: text, next: text.optional() },
      (a) => work.controlTask(worker.id, "progress", a),
    );
    expose(
      "result_submit",
      "提交结果和证据",
      { summary: text, files: z.array(id).optional() },
      (a) => {
        for (const file of a.files || [])
          ensure(s.get(file)?.runId === runId, "产物未生成");
        return s.patch(worker.id, { submission: a });
      },
    );
    expose("input_request", "请求缺失信息", { question: text }, (a) =>
      s.patch(worker.id, { question: a.question }),
    );
    return tools;
  }
  conversationTools(work, chat, runId, expose, own, limited);
  if (limited) return tools;
  for (const conn of s.all("connector").filter((c) => c.enabled))
    for (const tool of conn.tools.filter((t: any) =>
      conn.allowed.includes(t.name),
    )) {
      expose(
        tool.name,
        tool.description +
          " · arguments JSON Schema " +
          JSON.stringify(tool.schema).slice(0, 3500),
        { arguments: obj },
        (a) => {
          const current = s.need(conn.id, "connector");
          ensure(
            current.enabled &&
              current.allowed.includes(tool.name) &&
              current.tools.some(
                (entry: any) =>
                  entry.name === tool.name && entry.hash === tool.hash,
              ),
            "外部工具授权已变化",
            403,
          );
          work.mcp.validate(tool.schema, a.arguments);
          return { connector: conn.id, hash: tool.hash };
        },
        { external: true, effect: (a) => applicationEffect(tool, a.arguments) },
      );
    }
  return tools;
}
