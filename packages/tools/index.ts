import { reportTools, taskArtifact } from "./reports.ts";
import { createTaskTool, workspaceAccessTools } from "./access.ts";
import { delegateTools } from "./delegate.ts";
import { conversationTools } from "./conversation.ts";
import { learningTools } from "./learning.ts";
import { applicationTools } from "./applications.ts";
import { invokeMcp } from "../policy/approvals.ts";
import { type Effect } from "../policy/effects.ts";
import { finishAction } from "../events/outcomes.ts";
import { commandOf, subjectOf } from "../runtimes/progress.ts";
import { toolNames } from "../contracts/toolNames.ts";
import { textPage } from "./pages.ts";
import { readOffset } from "./fields.ts";
import { clock } from "../context/assembly.ts";
import { actionReceipt } from "../context/actions.ts";
import { capabilities } from "../runtimes/capabilities.ts";
import { err } from "../core/problem.ts";
import { repetition } from "../core/repetition.ts";
import { webFetch, webPolicy } from "./web.ts";
import { feedTools } from "./feed.ts";
import { emailTools } from "./email.ts";
import { browserTool } from "./browser.ts";
import { Subagents, subagentReport } from "../execution/subagents.ts";
import { taskView } from "../tasks/index.ts";
import { z } from "zod";
import type { Life } from "../core/life.ts";
import type { RunContext } from "../contracts/run.ts";
import type { WorkspaceRef } from "../workspaces/types.ts";
import type { ActionGrant, ActionPolicy } from "../policy/approvals.ts";
import { ensure } from "../storage/index.ts";
import type { Item } from "../contracts/index.ts";
import { isReadOnly } from "../contracts/permissions.ts";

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

export type ExposePolicy = ActionPolicy & {
  jsonSchema?: unknown;
  connector?: string;
};

export type Expose = (
  name: string,
  description: string,
  shape: z.ZodRawShape,
  fn: (
    args: any,
    signal: AbortSignal,
    grant: ActionGrant,
  ) => unknown,
  policy?: ExposePolicy,
) => void;

export type ToolScope = {
  budget?: { tool(): void };
  task?: Item;
  outcome?: (result: {
    submission?: { summary: string; files?: string[] };
    question?: string;
  }) => void;
  subagents?: Subagents;
  backend?: string;
  readOnly?: boolean;
};

const primary = new Set([
  "tool_search",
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
  "workspace_guide",
  "workspace_skill",
  "time_get",
  "status_get",
  "artifact_get",
  "artifact_create",
  "create_task",
  "delegate",
  "review",
  "wait_agents",
  "send_agent",
  "note_parent",
  "cancel_agent",
  "project_list",
  "open_conversation",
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
  run: RunContext,
  signal: AbortSignal,
  scope: ToolScope = {},
) {
  const { s, conversations } = work;
  const conversationId = run.conversationId ?? "main";
  const conversation = run.conversationId
    ? s.need(run.conversationId, "conversation")
    : undefined;
  const task =
    scope.task ??
    (run.role === "subagent" ? undefined : run.taskId ? s.get(run.taskId) : undefined);
  if (task)
    ensure(
      !run.conversationId || task.conversationId === run.conversationId,
      "Task does not match the current conversation",
      403,
    );
  const authority = run.authority;
  const planning = run.mode === "plan" || !!scope.readOnly;
  const backend =
    scope.backend ||
    task?.backend ||
    conversation?.backend ||
    s.prefs()["agent.default"];
  const pi = capabilities(backend).localTools;
  const names = toolNames(pi);
  const tools: Tools = Object.create(null);
  const direct = repetition<{ name: string; args: Record<string, unknown> }>();
  const conversationOnly = run.role === "primary";

  const own = (recordId: string, kind: string) => {
    const row = s.need(recordId, kind);
    ensure(
      kind === "rule" || kind === "skill" || row.conversationId === conversationId,
      "Outside the current conversation scope",
      403,
    );
    return row;
  };

  const expose: Expose = (
    name,
    description,
    shape,
    fn,
    policy = {},
  ) => {
    if (
      (planning || authority === "other") &&
      !policy.read &&
      !(planning && policy.shell && run.mode === "plan")
    )
      return;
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
      call: async (input, cell) => {
        const active = cell ? AbortSignal.any([signal, cell]) : signal;
        active.throwIfAborted();
        const args = policy.jsonSchema
          ? (input as Record<string, unknown>)
          : (schema.parse(input) as Record<string, unknown>);
        scope.budget?.tool();
        const source = pi ? "pi" : "acp";
        const details = {
          args,
          runId: run.runId,
          taskId: run.taskId,
          conversationId,
          directory: policy.directory ?? run.workspace?.root,
          connector: policy.connector,
          ...(policy.namespace
            ? { namespace: policy.namespace }
            : run.workspace?.namespace
              ? { namespace: run.workspace.namespace }
              : {}),
          source,
        };
        const command = commandOf(name, args);
        const operation = s.put("operation", {
          conversationId,
          decisionId: work.behaviors.get(signal)?.key,
          title: name,
          subject: subjectOf(s, name, args),
          ...(command ? { command } : {}),
          runId: run.runId,
          taskId: run.taskId,
          status: "running",
          source,
          repeated: direct({ name, args }),
          readOnly: !!policy.read,
          publish: !planning && authority !== "other",
        });
        try {
          const grant = await work.checkAction(
            run,
            name,
            details,
            active,
            policy,
          );
          active.throwIfAborted();
          if (scope.task) work.tasks.verify(scope.task);
          const output = await fn(args, active, grant);
          if (policy.external) {
            const request = {
              ...details,
              ...grant.scope,
              ...(output && typeof output === "object" ? output : {}),
              name,
              effect: grant.effect,
            };
            if (!grant.external)
              return work.requestMcp(operation, request, cell);
            return JSON.parse(await invokeMcp(work, operation, request));
          }
          finishAction(s, operation, "completed", {
            ...actionReceipt(name, output),
            subject: subjectOf(s, name, args, output),
          });
          if (!planning && authority !== "other" && !task)
            await work.afterAction(operation);
          return output === undefined ? { ok: true } : output;
        } catch (error) {
          const row = s.get(operation.id);
          if (row?.status === "running" && !row.approval) {
            const code = error instanceof Error && "statusCode" in error
              ? Number(error.statusCode)
              : undefined;
            const status = active.aborted
              ? "cancelled"
              : code === 408
                ? "expired"
                : code === 403
                  ? "denied"
                  : "failed";
            finishAction(
              s,
              operation,
              status,
              status === "cancelled" ? {} : { error: err(error).slice(0, 240) },
            );
          }
          throw error;
        }
      },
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
      const terms = String(a.query)
        .toLowerCase()
        .split(/[,，\s]+/)
        .map((term) => names.local(term.trim()))
        .filter(Boolean);
      const score = (name: string) => {
        if (!terms.length || terms.includes(name.toLowerCase())) return 3;
        if (terms.some((query) => name.toLowerCase().includes(query))) return 2;
        return Number(
          terms.some((query) =>
            tools[name].description.toLowerCase().includes(query),
          ),
        );
      };
      const matches = Object.keys(tools)
        .filter((name) => score(name) > 0)
        .sort((left, right) => score(right) - score(left) || left.localeCompare(right));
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

  if (conversationOnly && run.capability.createTasks)
    createTaskTool(work, run, expose);
  if (conversationOnly) {
    if (run.capability.writeIdentity || authority === "owner")
      feedTools(work, expose);
    if (authority === "owner" && !planning) emailTools(work, expose);
  }
  if (
    run.capability.spawnSubagents ||
    run.role === "worker" ||
    run.role === "subagent"
  ) {
    const subagents =
      scope.subagents ??
      (s.get(run.runId)?.kind === "run"
        ? new Subagents(work, run, {
            depth: Number(s.get(run.runId)?.depth ?? 0),
            task,
            modelCarrier: {
              backend: task?.backend ?? conversation?.backend,
              model: task?.model ?? conversation?.model,
              effort: task?.effort ?? conversation?.effort,
            },
          })
        : undefined);
    if (subagents && (run.capability.spawnSubagents || subagents.hasOwned()))
      delegateTools(work, run, expose, subagents);
  }
  if (run.role === "worker" || run.role === "subagent")
    reportTools(
      work,
      run,
      task ?? (run.role === "subagent" ? s.get(run.runId) : undefined),
      scope,
      expose,
    );
  if (conversationOnly)
    conversationTools(work, run, expose, own);

  const project =
    conversation?.projectId ? s.get(String(conversation.projectId)) : undefined;
  const workspaceAllowed =
    authority !== "other" &&
    !(authority === "own" && project?.proactive === "off");
  if (
    workspaceAllowed &&
    run.workspace &&
    run.capability.workspace !== "none" &&
    (pi || !!run.workspace.ssh)
  )
    workspaceAccessTools(work, run, expose);

  const web = webPolicy(s.prefs(), backend, run.capability.web);
  if (run.capability.web) {
    if (web.search === "suo")
      expose(
        "web_search",
        "Search public web pages; returns titles, URLs, snippets and provider.",
        {
          query: z.string().trim().min(1).max(400),
          count: z.number().int().min(1).max(10).default(5),
        },
        (a, active) => {
          ensure(web.search === "suo", "Search authorization changed", 403);
          return work.search.query(
            s.prefs()["search.provider"],
            a.query,
            a.count,
            active,
          );
        },
        { read: true },
      );
    if (web.fetch)
      expose(
        "web_fetch",
        "Fetch a public HTTP(S) page as Markdown with links.",
        { url: z.string().max(4096), offset: readOffset() },
        (a, active) => {
          ensure(web.fetch, "Web fetch is disabled", 403);
          return webFetch(a.url, a.offset, active);
        },
        { read: true },
      );
    if (web.browser === "suo")
      browserTool(
        expose,
        signal,
        !planning &&
          run.role === "primary" &&
          authority === "owner" &&
          run.capability.writeIdentity,
        () => web.browser === "suo",
      );
  }

  expose("time_get", "Current time and timezone", {}, () => clock(s), {
    read: true,
  });
  expose(
    "status_get",
    "Check the current run context and available tools.",
    {},
    () => ({
      conversationId,
      role: run.role,
      projectId: run.projectId,
      workspaceId: run.workspace?.id,
      tools: Object.keys(tools).map(names.exposed),
    }),
    { read: true },
  );
  expose(
    "artifact_create",
    "Deliver a UTF-8 text, Markdown or CSV file.",
    { title: text, content: z.string().max(200000) },
    (a) => {
      const file = conversations.file(
        conversationId,
        a.title,
        Buffer.from(a.content),
        true,
      );
      s.patch(file.id, { runId: run.runId });
      return { id: file.id, title: file.title };
    },
    { effect: "read" },
  );
  expose(
    "artifact_get",
    "Read a text attachment by offset.",
    { id, offset: readOffset() },
    (a) => {
      ensure(
        !task ||
          task.files.includes(a.id) ||
          taskArtifact(s, task, run.runId, a.id),
        "Outside the task scope",
      );
      const data = conversations.readFile(a.id, conversationId);
      const { text: content, nextOffset } = textPage(data, a.offset, 16000);
      return { content, nextOffset };
    },
    { read: true },
  );
  if (run.capability.mcp.length > 0) applicationTools(work, run, expose);
  if (conversationOnly)
    learningTools(work, run, expose);

  return tools;
}

export { subagentReport, taskView };
