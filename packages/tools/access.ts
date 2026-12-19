import { z } from "zod";
import {
  taskAccess,
  workspaceAccess,
  workspaceDirectory,
  type Item,
  type WorkspaceAccess,
} from "../contracts/index.ts";
import type { Life } from "../core/life.ts";
import {
  currentWorkspace,
  foreignProject,
  assertWritable,
  taskWorkspace,
  verifyWorkspace,
} from "../permissions/projects.ts";
import type { Workspace } from "../permissions/directories.ts";
import { planWorkspace } from "../permissions/workspace.ts";
import { taskForAgent } from "../context/agentView.ts";
import { ensure } from "../storage/index.ts";
import { type Expose, type Tools, text, id } from "./index.ts";
import { planTask } from "../tasks/index.ts";
import { workspaceTools } from "./workspace.ts";

function requestedAccess({
  access,
  directory,
  projectId,
}: {
  access?: WorkspaceAccess;
  directory?: string | null;
  projectId?: string;
}): WorkspaceAccess {
  return (
    access ??
    (directory === undefined && projectId === undefined ? "shell" : "read")
  );
}

export function workspaceAccessTools(
  work: Life,
  chat: string,
  signal: AbortSignal,
  tools: Tools,
  expose: Expose,
  exposedName: (id: string) => string,
  readOnly: boolean,
  worker?: Item,
  planning = false,
  localSkill = false,
) {
  const s = work.s;
  if (worker) {
    const grant = taskWorkspace(s, worker);
    if (grant) {
      if (worker.access.workspace !== "read") assertWritable(s, chat, grant);
      workspaceTools(expose, s, chat, signal, worker.access.workspace, grant);
    }
    return;
  }

  // Each tool closes over its approved root. Replacing a mount also revokes
  // outstanding tool references and commands from the previous root.
  const mounted = new Set<string>();
  let controller: AbortController | undefined;
  function mount(grant: Workspace, access: WorkspaceAccess) {
    if (localSkill) {
      ensure(!grant.ssh, "SSH 工作区不能运行本地技能程序", 403);
      assertWritable(s, chat, grant);
    }
    const project = foreignProject(s, chat, grant);
    const foreign = !!project;
    if (foreign || readOnly) access = "read";
    controller?.abort();
    for (const name of mounted) delete tools[name];
    mounted.clear();
    controller = new AbortController();
    workspaceTools(
      (name, ...args) => {
        expose(name, ...args);
        mounted.add(name);
      },
      s,
      chat,
      AbortSignal.any([signal, controller.signal]),
      access,
      grant,
      !!grant.binding && (planning || (foreign && !readOnly)),
    );
    return {
      directory: grant.directory,
      access,
      tools: [...mounted].map(exposedName),
      bound: !!grant.projectId,
      projectId: grant.projectId ?? project?.id,
      projectChat: project?.projectChat,
      guidance:
        foreign && !planning
          ? "Read-only here. Delegate changes or tests to the project conversation with projectId."
          : undefined,
    };
  }
  mount(currentWorkspace(s, chat), requestedAccess({}));
  if (readOnly && !planning) return;
  expose(
    "workspace_request",
    "Switch workspace. projectId picks a connected project, directory another folder, null asks the user. A specified directory or project is read-only by default; omit both to restore this chat's workspace and permissions.",
    {
      directory: workspaceDirectory.nullish(),
      projectId: id
        .min(1)
        .optional()
        .describe("Connected project ID"),
      reason: z
        .string()
        .trim()
        .min(1)
        .max(1000)
        .describe("Why access is needed"),
      access: (planning
        ? z.literal("read").default("read")
        : workspaceAccess.optional()
      ).describe("Access level; read-only by default when directory or project is set"),
    },
    (args, _signal, { workspace: grant }) => {
      ensure(grant, "请先申请目录访问权限", 403);
      verifyWorkspace(s, chat, grant);
      return mount(grant, requestedAccess(args));
    },
    {
      read: planning,
      workspace: (a) => {
        const plan = planWorkspace(
          s,
          chat,
          requestedAccess(a),
          a.reason,
          false,
          a.directory,
          a.projectId,
        );
        ensure(
          !planning || "grant" in plan,
          "Plan 模式仅可查阅已授权的目录",
          403,
        );
        return plan;
      },
    },
  );
}

export function taskTool(
  work: Life,
  chat: string,
  runId: string,
  expose: Expose,
  background: boolean,
) {
  const { s } = work;
  const permissionRevision = s.need(chat, "chat").agentRevision ?? 0;
  expose(
    "task_create",
    "Create a background task.",
    {
      title: text,
      goal: text.describe("Goal, constraints and acceptance criteria"),
      auto: z
        .boolean()
        .optional()
        .describe("false records the task only"),
      access: taskAccess.optional(),
      directory: workspaceDirectory
        .nullish()
        .describe("Defaults to bound project or default workspace; null asks the user"),
      projectId: id
        .min(1)
        .optional()
        .describe("Project conversation to handle the task"),
      files: z.array(id).optional().describe("Attached file IDs"),
      relation: z
        .enum(["new", "sub", "worker"])
        .optional()
        .describe("worker (default), sub child chat, or new chat"),
      notify: z
        .enum(["on_done", "on_all_done", "note", "none"])
        .optional()
        .describe("on_done per item, on_all_done merged, note record only, none silent"),
    },
    (a, _signal, { workspace: grant }) => {
      const source = s.get(runId)?.messageId;
      const task = work.task(
        chat,
        a.title,
        {
          auto: true,
          ...a,
          source,
          batchId: runId,
          topic: source ? s.msg(source).meta.topic : null,
        },
        grant,
        permissionRevision,
      );
      return taskForAgent(task, s.prefs().timezone);
    },
    {
      workspace: (args) =>
        background && args.auto !== false ? undefined : planTask(s, chat, args),
    },
  );
}
