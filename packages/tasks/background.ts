import { withProject } from "../context/projectScope.ts";
import { generatedFiles } from "./reports.ts";
import { prepareCopy } from "./copy.ts";
import { beginBudget, newTurn, TaskLimit } from "./limits.ts";
import { runTaskChat } from "./delegation.ts";
import { verifyTask } from "../permissions/task.ts";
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
  ensure(workspace, "Authorize the project directory first", 403);
  return work.s.patch(task.id, {
    projectId: workspace.projectId,
    workspaceRequest: null,
    binding: workspace.binding,
    temporaryWorkspace: workspace.binding ? null : workspace,
  });
}

export function background(this: Suo, task: Item) {
  const current = this.s.need(task.id, "task");
  return withProject(this.s, current.chat, current.projectId, () =>
    runBackground.call(this, current),
  );
}
async function runBackground(this: Suo, task: Item) {
  const s = this.s;
  if (this.active.has(task.id) || task.status !== "queued") return;
  const ctrl = new AbortController();
  this.active.set(task.id, ctrl);
  const runId = uid("run");
  s.tx(() => {
    task = s.patch(task.id, {
      status: "running",
      runId,
      attempt: task.attempt + 1,
      progress: task.workspaceRequest ? "Waiting for directory authorization" : "Preparing input",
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
    beginBudget(s, task, ctrl);
    if (task.workspaceRequest) {
      task = await prepareTask(this, task, ctrl.signal);
      ctrl.signal.throwIfAborted();
    }
    verifyTask(s, task);
    task = prepareCopy(s, task);
    const outputs: {
      text: string;
      files: string[];
      question?: string;
      submitted: boolean;
      limit?: TaskLimit;
    }[] = [];
    await this.fire(
      target,
      {
        kind: "task.dispatched",
        projectId: task.projectId,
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
            "This assistant cannot run background tasks right now; choose another assistant.",
          );
          signal.throwIfAborted();
          task = s.need(task.id, "task");
          if (target === task.chat) {
            target =
              task.targetChat && s.get(task.targetChat)
                ? task.targetChat
                : this.chats.new(
                    {
                      title: task.title,
                      relation:
                        task.relation === "worker" ? "new" : task.relation,
                      parentId: task.relation === "sub" ? task.chat : undefined,
                      work_in:
                        task.projectId ?? s.need(task.chat, "chat").projectId,
                      backend,
                    },
                    "agent",
                  ).id;
            s.patch(target, {
              origin: task.chat,
              ...(task.model ? { model: task.model } : {}),
              ...(task.effort ? { effort: task.effort } : {}),
              parentId:
                task.relation === "new"
                  ? undefined
                  : task.parentTask
                    ? s.need(task.parentTask).targetChat
                    : task.chat,
              delegatedTask: task.id,
            });
          }
          task = s.patch(task.id, {
            targetChat: target,
            receivedLength: task.goal.length,
            progress: "Running",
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
      const limit = outputs.find((item) => item.limit)?.limit;
      if (
        limit &&
        (latest.goal.length <= latest.receivedLength ||
          limit.status === "cost_exhausted")
      ) {
        finishTask(s, task.id, limit.status, {
          progress: latest.checkpoint?.completed || "",
          result: delivery || null,
          artifacts: files,
          error: limit.message,
        });
        return;
      }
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
            ...newTurn(latest),
            previousResult,
            previousArtifacts: files,
            files: [...new Set([...latest.files, ...files])],
            continuationAt: latest.receivedLength,
            progress: "Continuing with the follow-up requirement",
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
        if (task.parentTask && task.notify !== "none")
          s.add(
            s.need(task.parentTask).targetChat,
            "system",
            `${task.title}\n${body}`,
            {
              task: task.id,
              files,
            },
          );
      });
    } else if (s.need(task.id).status === "running")
      finishTask(s, task.id, "needs_review", {
        progress: "Handled by a rule; check the result",
      });
  } catch (e) {
    if (s.need(task.id).status === "running") {
      const problem = ctrl.signal.aborted ? ctrl.signal.reason : e;
      if (problem instanceof TaskLimit) {
        const current = s.need(task.id);
        finishTask(s, task.id, problem.status, {
          error: problem.message,
          progress: current.checkpoint?.completed || "",
          artifacts: [
            ...new Set([
              ...(current.previousArtifacts ?? []),
              ...generatedFiles(s, current),
            ]),
          ],
        });
        return;
      }
      if (problem instanceof Error && problem.name === "AbortError") {
        finishTask(s, task.id, "cancelled");
        return;
      }
      finishTask(s, task.id, "failed", { error: err(e) });
      if (target !== task.chat)
        s.add(target, "system", err(e), { task: task.id, error: true });
    }
  } finally {
    ctrl.abort();
    this.steering.delete(runId);
    this.active.delete(task.id);
    this.scheduleDrain();
  }
}
