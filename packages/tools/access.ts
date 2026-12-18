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
  boundProject,
  verifyWorkspace,
  type Workspace,
} from "../permissions/projects.ts";
import { planWorkspace } from "../permissions/workspace.ts";
import { ensure } from "../storage/index.ts";
import { type Expose, type Tools, text, id } from "./index.ts";
import { requestedTaskAccess } from "../tasks/index.ts";
import { workspaceTools } from "./workspace.ts";

export function workspaceAccessTools(
  work: Life,
  chat: string,
  runId: string,
  signal: AbortSignal,
  tools: Tools,
  expose: Expose,
  exposedName: (id: string) => string,
  readOnly: boolean,
  worker?: Item,
  planning = false,
) {
  const s = work.s;
  const permissionRevision = s.need(chat, "chat").agentRevision ?? 0;
  const project = boundProject(s, chat);
  if (worker) {
    const task = s.need(worker.id, "task");
    ensure(task.chat === chat, "任务与当前聊天不匹配", 403);
    const grant =
      task.temporaryWorkspace ||
      (task.binding && task.binding === project?.binding ? project : undefined);
    if (grant && task.access.workspace !== "none")
      workspaceTools(expose, s, chat, signal, task.access.workspace, grant);
    return;
  }

  // Each tool closes over its approved root. Replacing a mount also revokes
  // outstanding tool references and commands from the previous root.
  const mounted = new Set<string>();
  let controller: AbortController | undefined;
  function mount(grant: Workspace, access: WorkspaceAccess) {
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
    );
    return {
      directory: grant.directory,
      access,
      tools: [...mounted].map(exposedName),
      bound: !!grant.binding,
    };
  }
  if (project) mount(project, readOnly && !planning ? "read" : "shell");
  if (readOnly) return;
  expose(
    "workspace_request",
    "申请访问本机项目目录，成功后提供所申请 access 对应的目录工具。directory 为用户指定的目录，reason 为用途。",
    {
      directory: workspaceDirectory.optional(),
      reason: z.string().trim().min(1).max(1000),
      access: workspaceAccess.default("read"),
    },
    (args, _signal, { workspace: grant }) => {
      ensure(grant, "请先申请目录访问权限", 403);
      verifyWorkspace(s, chat, grant);
      return mount(grant, args.access);
    },
    {
      workspace: (a) =>
        planWorkspace(s, chat, a.access, a.reason, false, a.directory),
    },
  );
  expose(
    "task_create",
    "在需要独立、长时间或并行处理时交办任务。默认只分配附件；access.web 允许联网，access.workspace 允许访问本机文件（提供 directory 时默认为 read）。relation 默认为 worker，可选 new 或 sub。默认立即排队执行，auto=false 时等待手动派遣。",
    {
      title: text,
      goal: text,
      auto: z.boolean().optional(),
      access: taskAccess.optional(),
      directory: workspaceDirectory.optional(),
      files: z.array(id).optional(),
      relation: z.enum(["new", "sub", "worker"]).optional(),
    },
    (a, _signal, { workspace: grant }) => {
      const source = s.get(runId)?.messageId;
      return work.task(
        chat,
        a.title,
        {
          auto: true,
          ...a,
          source,
          topic: source ? s.msg(source).meta.topic : null,
        },
        grant,
        permissionRevision,
      );
    },
    {
      workspace: (a) => {
        const { workspace } = requestedTaskAccess(a);
        if (workspace === "none") return;
        return planWorkspace(s, chat, workspace, a.goal, true, a.directory);
      },
    },
  );
}
