import { processTools } from "./process.ts";
import {
  currentWorkspace,
  verifyWorkspace,
  assertWritable,
} from "../permissions/projects.ts";
import { verifyTask } from "../permissions/task.ts";
import { capabilities } from "../runtimes/capabilities.ts";
import { subjectOf } from "../runtimes/progress.ts";
import { toolNames } from "../contracts/toolNames.ts";
import { textPage } from "./pages.ts";
import { clock } from "../context/assembly.ts";
import { actionReceipt } from "../context/actions.ts";
import { applicationEffect, type Effect } from "../permissions/effects.ts";
import { invokeMcp } from "../permissions/actions.ts";
import { finishAction } from "../events/outcomes.ts";
import type { Budget } from "../core/budget.ts";
import { conversationTools } from "./conversation.ts";
import { repetition } from "../core/repetition.ts";
import { CodeMode } from "./code.ts";
import { workspaceAccessTools, taskTool } from "./access.ts";
import type { WorkspacePlan } from "../permissions/workspace.ts";
import {
  runPermission,
  type ActionGrant,
  type ActionPolicy,
} from "../permissions/mode.ts";
import { isReadOnly } from "../contracts/permissions.ts";
import { checkpointForAgent } from "../context/agentView.ts";
import { openWorkspaceHost } from "../host/open.ts";
import { webFetch, webPolicy } from "./web.ts";
import { browserTool } from "./browser.ts";
import { z } from "zod";
import type { Life } from "../core/life.ts";
import { ensure } from "../storage/index.ts";
import type { Item } from "../contracts/index.ts";
type Tool = {
  listed: boolean;
  external?: boolean;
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
    namespace?: string;
    jsonSchema?: unknown;
  },
) => void;
export type ToolScope = {
  skillShell?: { id: string; guard: () => void };
  budget?: Budget;
  worker?: Pick<Item, "id">;
  assignedFiles?: string[];
  outcome?: (result: {
    submission?: { summary: string; files?: string[] };
    question?: string;
  }) => void;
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
  "project_list",
  "history_search",
  "memory_search",
  "memory_propose",
  "topic_update",
  "task_get",
  "tree_get",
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
  const { limited = false } = scope;
  const worker = scope.worker && s.need(scope.worker.id, "task");
  if (worker)
    ensure(
      (worker.relation === "project" ? worker.targetChat : worker.chat) ===
        chat,
      "任务与当前聊天不匹配",
      403,
    );
  const conversation = s.need(chat, "chat");
  const readOnly =
    scope.readOnly ?? (!worker && isReadOnly(conversation.permission));
  const backend =
    scope.backend ||
    worker?.backend ||
    conversation.backend ||
    s.prefs()["agent.default"];
  const pi = capabilities(backend).localTools;
  const names = toolNames(pi);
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
      listed: !policy.external && primary.has(name),
      external: policy.external,
      description:
        policy.shell === "read" ? `Read and query only. ${description}` : description,
      get parameters() {
        if (parameters) return parameters;
        if (policy.jsonSchema)
          return (parameters = policy.jsonSchema as Tool["parameters"]);
        const generated = z.toJSONSchema(schema, { target: "draft-7", io: "input" });
        delete (generated as Record<string, unknown>).$schema;
        return (parameters = generated as Tool["parameters"]);
      },
      call: async (input, cell) => {
        const active = cell ? AbortSignal.any([signal, cell]) : signal;
        active.throwIfAborted();
        const args: any = policy.jsonSchema ? input : schema.parse(input);
        scope.budget?.tool();
        const details = {
          args,
          runId,
          taskId: worker?.id,
          directory: policy.directory,
          ...(policy.namespace ? { namespace: policy.namespace } : {}),
          skillId: scope.skillShell?.id,
          source: scope.skillShell
            ? "skill"
            : cell
              ? "code_mode"
              : pi
                ? "pi"
                : "acp",
        };
        const op = s.put("operation", {
          chat,
          decisionId: work.behaviors.get(signal)?.key,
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
            approval: scope.skillShell ? undefined : approval,
          });
          active.throwIfAborted();
          if (worker?.relation === "project") verifyTask(s, worker);
          const output = await fn(args, active, grant);
          if (policy.external) {
            const request = { ...details, ...output, name, effect };
            if (!grant.external) return work.requestMcp(op, request, cell);
            return JSON.parse(await invokeMcp(work, op, request));
          }
          finishAction(s, op, "completed", {
            ...actionReceipt(name, output),
            subject: subjectOf(s, name, args, output),
          });
          if (!readOnly && !limited) await work.afterAction(op);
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
  if (scope.skillShell) {
    const { guard } = scope.skillShell;
    const project = currentWorkspace(s, chat);
    ensure(!project.ssh, "SSH 工作区不能运行本地技能程序", 403);
    guard();
    assertWritable(s, chat, project);
    const open = async () => {
      guard();
      assertWritable(s, chat, project);
      return openWorkspaceHost(s, project, chat);
    };
    processTools(expose, s, chat, signal, project, open, false);
    return tools;
  }
  expose(
    "tool_search",
    "Find authorized tools and parameters by name or purpose; separate multiple exact names with commas.",
    {
      query: z.string().trim().max(128).default(""),
      offset: z.number().int().nonnegative().default(0),
    },
    (a) => {
      const terms = (a.query as string)
        .toLowerCase()
        .split(/[,，]/)
        .map((term) => names.local(term.trim()))
        .filter(Boolean);
      function score(name: string) {
        if (!terms.length || terms.includes(name.toLowerCase())) return 3;
        if (terms.some((q) => name.toLowerCase().includes(q))) return 2;
        return Number(
          terms.some((q) => tools[name].description.toLowerCase().includes(q)),
        );
      }
      const matches = Object.keys(tools)
        .filter((name) => score(name) > 0)
        .sort((a, b) => score(b) - score(a) || a.localeCompare(b));
      const page = matches.slice(a.offset, a.offset + 6);
      for (const name of page) tools[name].listed = true;
      return {
        total: matches.length,
        items: page.map((name) => ({
          name: names.exposed(name),
          description: tools[name].description,
          parameters: tools[name].parameters,
        })),
      };
    },
    { read: true },
  );
  if (!limited && !worker && !readOnly)
    taskTool(work, chat, runId, expose, capabilities(backend).background);
  if (!limited) {
    if (pi) {
      const code = new CodeMode();
      expose(
        "code_mode",
        "Run an async JS function body with tools and state. Call await tools.<name>(args) with local names (no suo_ prefix); return JSON. state keeps JSON across calls this turn.",
        { code: z.string().min(1).max(64000) },
        (a, active) => code.run(a.code, tools, active),
        { read: true },
      );
    }
    workspaceAccessTools(
      work,
      chat,
      signal,
      tools,
      expose,
      names.exposed,
      readOnly,
      worker,
      planning,
    );
    const web = () => webPolicy(s.prefs(), backend, worker?.access.web);
    if (web().search === "suo")
      expose(
        "web_search",
        "Search public web pages; returns titles, URLs, snippets and sources.",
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
        "Fetch the text and links of a public HTTP(S) page.",
        {
          url: z.string().max(4096),
          offset: z
            .number()
            .int()
            .nonnegative()
            .default(0)
            .describe("Read offset"),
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
  expose("time_get", "Current time and timezone", {}, () => clock(s), {
    read: true,
  });
  expose(
    "status_get",
    "Check available tools, current chat and task status for this turn.",
    {},
    () => ({
      chat,
      task: worker?.id,
      status: s.get(runId)?.status,
      tools: Object.keys(tools).map(names.exposed),
    }),
    { read: true },
  );
  expose(
    "artifact_create",
    "Deliver a UTF-8 text, Markdown or CSV file.",
    { title: text, content: z.string().max(200000) },
    (a) => {
      const file = chats.file(chat, a.title, Buffer.from(a.content), true);
      s.patch(file.id, { runId });
      return { id: file.id, title: file.title };
    },
  );
  expose(
    "artifact_get",
    "Read a text attachment by offset.",
    {
      id,
      offset: z
        .number()
        .int()
        .nonnegative()
        .default(0)
        .describe("Read offset"),
    },
    (a) => {
      ensure(
        !worker ||
          (scope.assignedFiles ?? worker.files).includes(a.id) ||
          s.get(a.id)?.runId === runId,
        "不在任务范围",
      );
      const data = chats.readFile(a.id, chat);
      const { text: content, nextOffset } = textPage(data, a.offset, 16000);
      return { content, nextOffset };
    },
    { read: true },
  );
  if (worker) {
    expose(
      "progress_report",
      "Report task progress.",
      { progress: text.describe("Progress"), next: text.optional().describe("Next step to resume") },
      (a) => {
        const task = work.controlTask(worker.id, "progress", a);
        return { checkpoint: checkpointForAgent(task.checkpoint) };
      },
    );
    expose(
      "result_submit",
      "Submit the completed task result and evidence.",
      {
        summary: text.trim().min(1).describe("Result and evidence"),
        files: z.array(id).optional().describe("Generated files to deliver"),
      },
      (a) => {
        for (const file of a.files || []) {
          const target = s.need(file, "file");
          ensure(
            target.chat === chat && target.runId === runId && target.generated,
            "请选择本次任务生成的文件",
          );
        }
        if (scope.outcome) scope.outcome({ submission: a });
        else s.patch(worker.id, { submission: a, question: null });
        return { submitted: true, files: a.files };
      },
    );
    expose("input_request", "Request missing information.", {
      question: text.trim().min(1).describe("Question for the user"),
    }, (a) => {
      if (scope.outcome) scope.outcome({ question: a.question });
      else s.patch(worker.id, { question: a.question, submission: null });
      return { requested: true };
    });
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
        String(tool.description).slice(0, 512),
        {},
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
          work.mcp.validate(tool.schema, a);
          return { connector: conn.id, hash: tool.hash };
        },
        { external: true, jsonSchema: tool.schema, effect: (a) => applicationEffect(tool, a) },
      );
    }
  return tools;
}
