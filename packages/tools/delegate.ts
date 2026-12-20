import { executionChat } from "../context/projectScope.ts";
import { z } from "zod";
import { taskForAgent } from "../context/agentView.ts";
import type { Item } from "../contracts/index.ts";
import type { Life } from "../core/life.ts";
import { currentWorkspace, taskWorkspace } from "../permissions/projects.ts";
import { ensure } from "../storage/index.ts";
import { delegationBudget } from "../tasks/limits.ts";
import type { Expose } from "./index.ts";

export function delegateTools(
  work: Life,
  chat: string,
  runId: string,
  expose: Expose,
  worker?: Item,
) {
  const { s } = work;
  if (worker)
    expose(
      "note_parent",
      "Send a progress note to the parent.",
      { note: z.string().trim().min(1).max(8192) },
      ({ note }) => {
        const task = s.need(worker.id, "task");
        ensure(task.status === "running", "任务已结束", 409);
        const parent = task.parentTask
          ? s.need(task.parentTask, "task")
          : undefined;
        const target = parent?.targetChat ?? task.chat;
        s.add(target, "system", note, { task: task.id, from: task.targetChat });
        if (parent) work.steering.get(parent.runId)?.(note, () => {});
        s.patch(task.id, { progress: note });
        return { delivered: true };
      },
    );
  expose(
    "delegate",
    "Start a child task. Use new for a private copy, share for the current workspace. Budget counts model calls, cost and seconds.",
    {
      task: z.string().trim().min(1).max(16000),
      workspace: z.enum(["new", "share"]).default("new"),
      budget: delegationBudget.optional(),
      model: z.string().trim().min(1).max(300).optional(),
    },
    (a) => {
      const parent = worker ? s.need(worker.id, "task") : undefined;
      const conversation = executionChat(s, chat);
      const project = conversation.projectId
        ? s.need(conversation.projectId, "project")
        : undefined;
      ensure(!project || project.binding, "请先连接项目", 403);
      const mount = parent
        ? taskWorkspace(s, parent)
        : project && !project.directory
          ? undefined
          : currentWorkspace(s, chat);
      ensure(
        !mount?.ssh || a.workspace === "share",
        "SSH 目录请使用共享工作区",
      );
      const access = parent?.access ?? {
        workspace: mount ? "shell" : "none",
        web: project?.projectKind === "browser",
      };
      ensure(
        access.workspace === "none" || mount,
        "父任务的目录授权已失效",
        403,
      );
      const task = work.task(
        chat,
        a.task.slice(0, 100),
        {
          goal: a.task,
          auto: true,
          delegated: true,
          access,
          workspace: a.workspace,
          budget: a.budget,
          model: a.model,
          source: s.get(runId)?.messageId,
          backend: parent?.backend,
          notify: parent ? "note" : "on_done",
        },
        mount,
        undefined,
        parent,
      );
      return taskForAgent(task);
    },
  );
}
