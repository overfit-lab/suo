import { executionChat } from "../context/projectScope.ts";
import { z } from "zod";
import {
  taskAccess,
  workspaceDirectory,
  type Item,
  type WorkspaceAccess,
} from "../contracts/index.ts";
import type { Life } from "../core/life.ts";
import {
  currentWorkspace,
  assertWritable,
  taskWorkspace,
} from "../permissions/projects.ts";
import type { Workspace } from "../permissions/directories.ts";
import { taskForAgent } from "../context/agentView.ts";
import { ensure } from "../storage/index.ts";
import { type Expose, type Tools, text, id } from "./index.ts";
import { planTask } from "../tasks/index.ts";
import { workspaceTools } from "./workspace.ts";
import { mountGuide } from "./guidance.ts";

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
  localTools = true,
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
    const localAcp = !localTools && !grant.ssh;
    const guide = localSkill
      ? undefined
      : mountGuide(tools, s, chat, grant, active, localAcp);
    if (!localAcp || localSkill) {
      workspaceTools(
        guide ? guide.wrap(register) : register,
        s,
        chat,
        active,
        access,
        grant,
        source,
        !worker && !!grant.binding && planning,
      );
    }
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
    "Create a task. By default it queues to run in the background when the assistant supports background work; auto=false only records it. access.workspace defaults to none; set it to read, write or shell to grant workspace access, and optionally provide directory or projectId as the task's working directory.",
    {
      title: text,
      goal: text.describe("Goal, constraints and acceptance criteria"),
      auto: z.boolean().optional().describe("false records the task only"),
      access: taskAccess
        .optional()
        .describe("Web and workspace access for the task; workspace defaults to none"),
      directory: workspaceDirectory
        .optional()
        .describe(
          "Working directory path. Omit to use the chat's workspace when access.workspace is set",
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
