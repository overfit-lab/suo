import { executionChat } from "../context/projectScope.ts";
import { defaultProjectId } from "../contracts/project.ts";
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
import { mountGuide, withGuide } from "./guidance.ts";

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
  source: string | undefined,
  readOnly: boolean,
  worker?: Item,
  planning = false,
  localSkill = false,
) {
  const s = work.s;
  // Each tool closes over its approved root. Replacing a mount also revokes
  // outstanding tool references and commands from the previous root.
  const mounted = new Set<string>();
  let controller: AbortController | undefined;
  function mount(grant: Workspace, access: WorkspaceAccess) {
    if (localSkill) {
      ensure(!grant.ssh, "Skill programs cannot run in an SSH workspace", 403);
      assertWritable(s, chat, grant);
    }
    if (readOnly) access = "read";
    controller?.abort();
    for (const name of mounted) delete tools[name];
    mounted.clear();
    controller = new AbortController();
    const active = AbortSignal.any([signal, controller.signal]);
    const register: Expose = (name, ...args) => {
      expose(name, ...args);
      mounted.add(name);
    };
    const guide = localSkill
      ? undefined
      : mountGuide(tools, s, chat, grant, active, register);
    workspaceTools(
      guide?.scoped ?? register,
      s,
      chat,
      active,
      access,
      grant,
      source,
      !worker && !!grant.binding && planning,
    );
    return {
      guide,
      directory: grant.directory,
      access,
      tools: [...mounted].map(exposedName),
      bound: !!grant.projectId,
    };
  }
  if (worker) {
    const grant = taskWorkspace(s, worker);
    if (grant) {
      if (worker.access.workspace !== "read") assertWritable(s, chat, grant);
      mount({ ...grant, isolated: true }, worker.access.workspace);
    }
    return;
  }
  const conversation = executionChat(s, chat);
  if (!s.get(conversation.projectId)?.directory) return;
  mount(currentWorkspace(s, chat), requestedAccess({}));
  if (
    conversation.projectId !== defaultProjectId ||
    conversation.copy ||
    conversation.delegatedTask
  )
    return;
  if (readOnly && !planning) return;
  expose(
    "workspace_request",
    "Switch workspace. projectId selects a connected project, directory selects another folder, and directory: null asks the user to choose a folder. Provide one of projectId, directory or directory: null; omit all three to restore this chat's workspace and permissions.",
    {
      directory: workspaceDirectory
        .nullish()
        .describe("Directory path, or null to ask the user"),
      projectId: id.min(1).optional().describe("Connected project ID"),
      reason: z
        .string()
        .trim()
        .min(1)
        .max(1000)
        .describe("Why access is needed"),
      access: (planning
        ? z.literal("read").default("read")
        : workspaceAccess.optional()
      ).describe("Access level; defaults to read for a selected folder or project"),
    },
    async (args, _signal, { workspace: grant }) => {
      ensure(grant, "Request directory access first", 403);
      verifyWorkspace(s, chat, grant);
      const { guide, ...result } = mount(grant, requestedAccess(args));
      return guide ? withGuide(result, await guide.guide()) : result;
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
          "Plan mode can only read authorized directories",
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
    "Create a task. By default it queues to run in the background when the assistant supports background work; auto=false only records it. access.workspace defaults to none; set it to read, write or shell to grant workspace access, and provide directory or projectId to select a workspace (directory: null asks the user).",
    {
      title: text,
      goal: text.describe("Goal, constraints and acceptance criteria"),
      auto: z.boolean().optional().describe("false records the task only"),
      access: taskAccess
        .optional()
        .describe("Web and workspace access for the task; workspace defaults to none"),
      directory: workspaceDirectory
        .nullish()
        .describe(
          "Workspace directory; null asks the user. Omit to use the chat's workspace when access.workspace is set",
        ),
      projectId: id.min(1).optional().describe("Project for this task"),
      files: z.array(id).optional().describe("Attached file IDs"),
      relation: z
        .enum(["new", "sub", "worker"])
        .optional()
        .describe("worker (default), sub child chat, or new chat"),
      notify: z
        .enum(["on_done", "on_all_done", "note", "none"])
        .optional()
        .describe(
          "on_done per item, on_all_done merged, note record only, none silent",
        ),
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
