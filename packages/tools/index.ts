import { executionChat, bindProjectCall } from "../context/projectScope.ts";
import { runAuthority } from "../permissions/authority.ts";
import { reportTools, taskArtifact } from "./reports.ts";
import type { ChildTurns } from "../tasks/children.ts";
import { delegateTools } from "./delegate.ts";
import { verifyTask } from "../permissions/task.ts";
import { capabilities } from "../runtimes/capabilities.ts";
import { subjectOf } from "../runtimes/progress.ts";
import { toolNames } from "../contracts/toolNames.ts";
import { textPage } from "./pages.ts";
import { readOffset } from "./fields.ts";
import { clock } from "../context/assembly.ts";
import { actionReceipt } from "../context/actions.ts";
import { applicationTools } from "./applications.ts";
import { type Effect } from "../permissions/effects.ts";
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
import { webFetch, webPolicy } from "./web.ts";
import { feedTools } from "./feed.ts";
import { emailTools } from "./email.ts";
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
    connector?: string;
    jsonSchema?: unknown;
  },
) => void;
export type ToolScope = {
  children?: ChildTurns;
  skillExecution?: string;
  budget?: Budget;
  worker?: Pick<Item, "id">;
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
  "feed_subscribe",
  "feed_list",
  "feed_read",
  "feed_read_article",
  "email_search",
  "email_read",
  "email_create_draft",
  "email_send",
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
  "delegate",
  "review",
  "wait_agents",
  "send_agent",
  "cancel_agent",
  "note_parent",
  "project_list",
  "chat_open",
  "history_search",
  "memory_search",
  "memory_propose",
  "intention_create",
  "intention_list",
  "intention_cancel",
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
  if (worker) ensure(worker.chat === chat, "Task does not match the current chat", 403);
  const conversation = executionChat(s, chat);
  const project = s.get(conversation.projectId);
  const authority = runAuthority(s, chat, runId, worker?.id);
  const readOnly =
    authority === "other" ||
    (scope.readOnly ?? (!worker && isReadOnly(conversation.permission)));
  const backend = scope.skillExecution
    ? ""
    : scope.backend ||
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
      kind === "rule"
        ? work.tree.visible(row, chat)
        : kind === "skill" || row.chat === chat,
      "Outside the current chat scope",
      403,
    );
    return row;
  };
  const expose: Expose = (name, description, shape, fn, policy = {}) => {
    if (readOnly && !policy.read && !(planning && policy.shell)) return;
    ensure(!tools[name], `Duplicate tool name ${name}`);
    const schema = z.object(shape).strict();
    let parameters: Tool["parameters"] | undefined;
    tools[name] = {
      listed: !!policy.external || primary.has(name),
      external: policy.external,
      description:
        policy.shell === "read"
          ? `Read and query only. ${description}`
          : description,
      get parameters() {
        if (parameters) return parameters;
        if (policy.jsonSchema)
          return (parameters = policy.jsonSchema as Tool["parameters"]);
        const generated = z.toJSONSchema(schema, {
          target: "draft-7",
          io: "input",
        });
        delete (generated as Record<string, unknown>).$schema;
        return (parameters = generated as Tool["parameters"]);
      },
      call: bindProjectCall<Tool["call"]>(async (input, cell) => {
        const active = cell ? AbortSignal.any([signal, cell]) : signal;
        active.throwIfAborted();
        const args: any = policy.jsonSchema ? input : schema.parse(input);
        scope.budget?.tool();
        const details = {
          args,
          runId,
          taskId: worker?.id,
          directory: policy.directory,
          connector: policy.connector,
          ...(policy.namespace ? { namespace: policy.namespace } : {}),
          skillId: scope.skillExecution,
          source: scope.skillExecution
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
            mode:
              scope.skillExecution && !policy.external
                ? "full"
                : planning
                  ? "plan"
                  : !limited && !readOnly
                    ? permission()
                    : undefined,
            approval,
          });
          active.throwIfAborted();
          if (worker) verifyTask(s, worker);
          const output = await fn(args, active, grant);
          if (policy.external) {
            const request = {
              ...details,
              ...grant.scope,
              ...output,
              name,
              effect,
            };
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
      }),
    };
  };
  expose(
    "tool_search",
    "Find authorized tools and parameters by name or keywords (comma or space separated).",
    {
      query: z.string().trim().max(128).default(""),
      offset: readOffset(),
    },
    (a) => {
      const terms = (a.query as string)
        .toLowerCase()
        .split(/[,，\s]+/)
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
      const pageSize = 20;
      const page = matches.slice(a.offset, a.offset + pageSize);
      for (const name of page) tools[name].listed = true;
      return {
        total: matches.length,
        nextOffset:
          a.offset + page.length < matches.length
            ? a.offset + page.length
            : null,
        items: page.map((name) => ({
          name: names.exposed(name),
          description: tools[name].description,
          parameters: tools[name].parameters,
        })),
      };
    },
    { read: true },
  );
  if (!limited && !readOnly && !scope.skillExecution && (pi || !!worker))
    delegateTools(work, chat, runId, expose, worker, scope.children);
  if (!limited && !worker && !readOnly)
    taskTool(work, chat, runId, expose, capabilities(backend).background);
  if (!limited && !worker && !scope.skillExecution) {
    feedTools(work, expose);
    emailTools(work, expose);
  }
  if (!limited) {
    if (pi && !scope.skillExecution) {
      const code = new CodeMode();
      expose(
        "code_mode",
        "Run an async JS function body with tools and state. Call await tools.<name>(args) with local names; return JSON. state keeps JSON across calls this turn.",
        { code: z.string().min(1).max(64000) },
        (a, active) => code.run(a.code, tools, active),
        { read: true },
      );
    }
    if (
      authority !== "other" &&
      !(authority === "own" && project?.proactive === "off")
    )
      workspaceAccessTools(
        work,
        chat,
        signal,
        tools,
        expose,
        names.exposed,
        worker?.source ?? s.get(runId)?.messageId,
        readOnly,
        worker,
        planning,
        !!scope.skillExecution,
        pi,
      );
    const web = () => webPolicy(s.prefs(), backend, worker?.access.web);
    if (web().search === "suo")
      expose(
        "web_search",
        "Search public web pages; returns titles, URLs, snippets and provider.",
        {
          query: z.string().trim().min(1).max(400),
          count: z.number().int().min(1).max(10).default(5),
        },
        (a, active) => {
          ensure(web().search === "suo", "Search authorization changed", 403);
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
          offset: readOffset(),
        },
        (a, active) => {
          ensure(web().fetch, "Web fetch is disabled", 403);
          return webFetch(a.url, a.offset, active);
        },
        { read: true },
      );
    if (
      web().browser === "suo" &&
      (project?.projectKind !== "browser" || project.binding)
    )
      browserTool(
        expose,
        signal,
        !readOnly && !worker,
        () =>
          web().browser === "suo" &&
          (project?.projectKind !== "browser" ||
            s.get(project.id)?.binding === project.binding),
      );
  }
  expose("time_get", "Current time and timezone", {}, () => clock(s), {
    read: true,
  });
  expose(
    "status_get",
    "Check the current chat and available tools for this turn.",
    {},
    () => ({
      chat,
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
      offset: readOffset(),
    },
    (a) => {
      ensure(
        !worker ||
          worker.files.includes(a.id) ||
          taskArtifact(s, worker, runId, a.id),
        "Outside the task scope",
      );
      const data = chats.readFile(a.id, chat);
      const { text: content, nextOffset } = textPage(data, a.offset, 16000);
      return { content, nextOffset };
    },
    { read: true },
  );
  if (
    !limited &&
    (!worker || (worker.projectId === project?.id && project?.connector))
  )
    applicationTools(work, project, expose);
  if (worker) reportTools(work, runId, worker, scope, expose);
  else conversationTools(work, chat, runId, expose, own, limited);
  return tools;
}
