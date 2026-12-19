import { runTaskChat, projectBusy } from "./project.ts";
import { taskDestination, verifyTask } from "../permissions/task.ts";
import { capabilities } from "../runtimes/capabilities.ts";
import { finishTask } from "../events/outcomes.ts";
import type { Suo } from "../core/index.ts";
import { err } from "../core/life.ts";
import type { Item } from "../contracts/index.ts";
import { ensure, uid } from "../storage/index.ts";

async function prepareTask(work: Suo, task: Item, signal: AbortSignal) {
  const request = task.workspaceRequest;
  if (!request) return task;
  const { workspace } = await work.checkAction(
    task.chat,
    "task_create",
    {
      runId: task.runId,
      taskId: task.id,
      args: { title: task.title, goal: task.goal, access: task.access },
    },
    signal,
    { workspace: { request } },
  );
  signal.throwIfAborted();
  ensure(workspace, "请先授权项目目录", 403);
  const route = taskDestination(
    work.s,
    task.chat,
    task.access.workspace,
    workspace,
  );
  return work.s.patch(task.id, {
    ...route,
    projectId: workspace.projectId,
    workspaceRequest: null,
    binding: workspace.binding,
    temporaryWorkspace: workspace.binding ? null : workspace,
  });
}

export async function background(this: Suo, task: Item) {
  const s = this.s;
  task = s.need(task.id, "task");
  if (this.active.has(task.id) || task.status !== "queued") return;
  if (task.relation === "project" && projectBusy(this, task.targetChat)) return;
  const ctrl = new AbortController();
  this.active.set(task.id, ctrl);
  const runId = uid("run");
  s.tx(() => {
    task = s.patch(task.id, {
      status: "running",
      runId,
      attempt: task.attempt + 1,
      progress: task.workspaceRequest ? "等待目录授权" : "准备输入",
      result: null,
      artifacts: [],
      question: null,
      submission: null,
    });
    s.put(
      "attempt",
      {
        taskId: task.id,
        chat: task.chat,
        backend: task.backend,
        attempt: task.attempt,
        status: "running",
        files: task.files,
      },
      runId,
    );
  });
  let target = task.chat;
  try {
    if (task.workspaceRequest) {
      task = await prepareTask(this, task, ctrl.signal);
      ctrl.signal.throwIfAborted();
      if (
        task.relation === "project" &&
        projectBusy(this, task.targetChat, task.id)
      ) {
        s.patch(runId, { status: "completed" });
        s.patch(task.id, { status: "queued", progress: "等待项目对话" });
        return;
      }
    }
    verifyTask(s, task);
    const project = task.relation === "project";
    if (project) target = task.targetChat;

    const outputs: {
      text: string;
      files: string[];
      question?: string;
      submitted: boolean;
    }[] = [];
    await this.fire(
      target,
      {
        kind: "task.dispatched",
        source: "task",
        id: runId,
        taskId: task.id,
        title: task.title,
        correlationId: task.id,
      },
      "event",
      {
        signal: ctrl.signal,
        fallback: task.backend,
        run: async (backend, instructions, signal, branch) => {
          s.patch(runId, { backend });
          ensure(
            capabilities(backend).background,
            "这位助手暂时无法在后台执行任务，请更换助手。",
          );
          signal.throwIfAborted();
          task = s.need(task.id, "task");
          if (!project && target === task.chat) {
            target =
              task.targetChat && s.get(task.targetChat)
                ? task.targetChat
                : this.chats.new(
                    {
                      title: task.title,
                      relation:
                        task.relation === "worker" ? "new" : task.relation,
                      parentId: task.relation === "sub" ? task.chat : undefined,
                      backend,
                    },
                    "agent",
                  ).id;
            s.patch(target, { origin: task.chat });
          }
          task = s.patch(task.id, {
            targetChat: target,
            receivedLength: task.goal.length,
            progress: project ? "项目对话正在处理" : "执行中",
          });
          const result = await runTaskChat(
            this,
            task,
            backend,
            instructions,
            signal,
            branch,
          );
          outputs.push(result);
          return result.text;
        },
      },
    );
    ctrl.signal.throwIfAborted();
    if (outputs.length) {
      const question =
        outputs
          .map((output) => output.question)
          .filter(Boolean)
          .join("\n") || null;
      const delivery = outputs.map((output) => output.text).join("\n\n");
      const generated = outputs.flatMap((output) => output.files);
      const latest = s.patch(task.id, {
        question,
        submission: outputs.every((output) => output.submitted)
          ? { summary: delivery, files: generated }
          : null,
      });
      const files = [
        ...new Set([...(latest.previousArtifacts ?? []), ...generated]),
      ];
      if (latest.goal.length > latest.receivedLength) {
        const previousResult = question || delivery;
        s.tx(() => {
          s.patch(runId, {
            status: "completed",
            result: previousResult,
            artifacts: files,
          });
          s.patch(task.id, {
            status: "queued",
            previousResult,
            previousArtifacts: files,
            files: [...new Set([...latest.files, ...files])],
            continuationAt: latest.receivedLength,
            progress: "继续处理补充要求",
          });
        });
        return;
      }
      const status = question
        ? "waiting_input"
        : latest.submission
          ? "completed"
          : "needs_review";
      s.tx(() => {
        finishTask(s, task.id, status, {
          result: delivery,
          artifacts: files,
        });
        if (
          task.relation === "worker" &&
          status === "completed" &&
          !s.db
            .prepare(
              "SELECT 1 FROM messages WHERE chat=? AND role='user' AND source!='delegate' LIMIT 1",
            )
            .get(target)
        )
          this.chats.change(target, { archived: true });
        const body = question || delivery;
        const batchResult =
          task.notify === "on_all_done" && status === "completed"
            ? task.title
            : undefined;
        if (task.notify !== "none")
          s.add(
            task.chat,
            "system",
            batchResult ? body : `${task.title}\n${body}`,
            {
              task: task.id,
              batchResult,
              topic: task.topic,
              files,
            },
          );
        if (task.notify !== "none" && task.notify !== "note")
          s.inbox(task.chat, task.title, body.slice(0, 500), {
            task: task.id,
          });
      });
    } else if (s.need(task.id).status === "running")
      finishTask(s, task.id, "needs_review", {
        progress: "已交由规则处理，请核对结果",
      });
  } catch (e) {
    if (s.need(task.id).status === "running") {
      if (e instanceof Error && e.name === "AbortError") {
        finishTask(s, task.id, "cancelled");
        return;
      }
      finishTask(s, task.id, "failed", { error: err(e) });
      if (target !== task.chat)
        s.add(target, "system", err(e), { task: task.id, error: true });
      if (task.notify !== "none")
        s.inbox(task.chat, "任务未完成 · " + task.title, err(e), {
          task: task.id,
        });
    }
  } finally {
    ctrl.abort();
    this.steering.delete(runId);
    this.active.delete(task.id);
    this.scheduleDrain();
  }
}
