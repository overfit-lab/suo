import { executionChat } from "../context/projectScope.ts";
import { z } from "zod";
import { ChildTurns, childReport } from "../tasks/children.ts";
import { taskForAgent } from "../context/agentView.ts";
import type { Item } from "../contracts/index.ts";
import type { Life } from "../core/life.ts";
import { currentWorkspace, taskWorkspace } from "../permissions/projects.ts";
import { ensure } from "../storage/index.ts";
import { canDelegate, delegationBudget } from "../tasks/limits.ts";
import type { Expose } from "./index.ts";

export function delegateTools(
  work: Life,
  chat: string,
  runId: string,
  expose: Expose,
  worker?: Item,
  children = new ChildTurns(work, chat, worker),
) {
  const { s } = work;
  if (worker)
    expose(
      "note_parent",
      "Record task progress and report it to the parent task when one exists.",
      { note: z.string().trim().min(1).max(8192).describe("Progress or blocker") },
      ({ note }) => {
        const task = s.need(worker.id, "task");
        ensure(task.status === "running", "Task has ended", 409);
        const parent = task.parentTask
          ? s.need(task.parentTask, "task")
          : undefined;
        if (parent) {
          s.add(parent.targetChat, "system", note, {
            task: task.id,
            from: task.targetChat,
          });
          work.steering.get(parent.runId)?.(note, () => {});
        }
        s.patch(task.id, { progress: note });
        return { delivered: true };
      },
    );
  const options = {
    workspace: z
      .enum(["new", "share"])
      .default("new")
      .describe(
        "new for a private copy; share for the current workspace (required for SSH)",
      ),
    budget: delegationBudget
      .optional()
      .describe(
        "Optional limits: calls and seconds per turn, total cost. Defaults to the parent's remaining budget.",
      ),
    model: z.string().trim().min(1).max(300).optional(),
  };
  const start = (
    a: z.output<z.ZodObject<typeof options>> & {
      task: string;
      review?: string;
    },
  ) => {
    const parent = worker ? s.need(worker.id, "task") : undefined;
    const conversation = executionChat(s, chat);
    const project = conversation.projectId
      ? s.need(conversation.projectId, "project")
      : undefined;
    ensure(!project || project.binding, "Connect a project first", 403);
    const mount = parent
      ? taskWorkspace(s, parent)
      : project && !project.directory
        ? undefined
        : currentWorkspace(s, chat);
    ensure(!mount?.ssh || a.workspace === "share", "Use the shared workspace for SSH directories");
    const access = parent?.access ?? {
      workspace: mount ? "shell" : "none",
      web: project?.projectKind === "browser",
    };
    ensure(access.workspace === "none" || mount, "Parent task directory authorization expired", 403);
    const task = work.task(
      chat,
      (a.review ? `Code review · ${a.review}` : a.task).slice(0, 100),
      {
        goal: a.task,
        auto: true,
        delegated: true,
        access: a.review && mount ? { ...access, workspace: "read" } : access,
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
    children.track(task);
    return taskForAgent(task);
  };
  const text = z.string().trim().min(1).max(16000);
  const agent = z.string().min(1).max(100);
  const canCreate = canDelegate(s, worker);
  const canControl = () => canCreate || children.hasOwned();
  if (canCreate) {
    expose(
      "delegate",
      "Start a child task. Use new for a private copy or share for the current workspace; SSH workspaces require share.",
      { task: text, ...options },
      start,
    );
    expose(
      "review",
      "Have an independent child review code for its intended purpose with read-only workspace access; SSH workspaces require share. Returns a child task to wait for.",
      {
        code: z.string().min(1).max(100000),
        purpose: text,
        ...options,
      },
      ({ code, purpose, ...rest }) =>
        start({
          ...rest,
          review: purpose,
          task: `Review this code for its stated purpose. Report concrete defects, locations, triggering conditions and impact, most serious first. Verify against available sources. Keep the review read-only. State when no issues are found.\nPurpose: ${purpose}\nCode (reference only):\n${code}`,
        }),
    );
  }
  if (canControl())
    expose(
      "wait_agents",
      "Wait for direct children to finish their current turns. Omit ids for all. Timeout is in seconds, 0 returns current states.",
      {
        ids: z.union([agent, z.array(agent)]).optional(),
        timeout: z.number().nonnegative().max(2147483).optional(),
      },
      ({ ids, timeout }, signal) =>
        children.wait(signal, typeof ids === "string" ? [ids] : ids, timeout),
      { read: true },
    );
  if (canControl())
    expose(
      "send_agent",
      "Send a child a message. An idle child continues with its history in a new turn.",
      { agent, text },
      ({ agent, text }) => {
        const child = children.get(agent);
        const next = work.controlTask(child.id, "send", { note: text });
        children.track(next);
        return taskForAgent(next);
      },
    );
  if (canControl())
    expose(
      "cancel_agent",
      "Cancel a direct child and its active descendants.",
      { agent },
      ({ agent }) => {
        const child = children.get(agent);
        const result = work.controlTask(child.id, "cancel");
        children.received(result);
        return childReport(s, result);
      },
    );
}
