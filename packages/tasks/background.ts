import { clock } from "../context/assembly.ts";
import { Budget } from "../core/budget.ts";
import { finishTask } from "../events/outcomes.ts";
import type { Suo } from "../core/index.ts";
import { err } from "../core/life.ts";
import { registry } from "../tools/index.ts";
import type { Item } from "../contracts/index.ts";
import { ensure, uid } from "../storage/index.ts";
export async function background(this: Suo, task: Item) {
  const s = this.s;
  const ctrl = new AbortController();
  this.active.set(task.id, ctrl);
  const runId = uid("run");
  s.tx(() => {
    s.patch(task.id, {
      status: "running",
      runId,
      attempt: task.attempt + 1,
      progress: "准备输入",
      question: null,
      submission: null,
    });
    s.put(
      "attempt",
      {
        taskId: task.id,
        chat: task.chat,
        backend: task.backend,
        attempt: task.attempt + 1,
        status: "running",
        files: task.files,
      },
      runId,
    );
  });
  let target = task.chat;
  try {
    let executed = false;
    await this.fire(
      task.chat,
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
        run: async (instructions) => {
          executed = true;
          const budget = new Budget(s, runId, task.chat, "background");
          if (task.relation !== "worker") {
            const old = task.targetChat && s.get(task.targetChat);
            const window =
              old ||
              this.chats.new(
                {
                  title: task.title,
                  relation: task.relation,
                  parentId: task.relation === "sub" ? task.chat : undefined,
                  backend: task.backend,
                },
                "agent",
              );
            target = window.id;
            s.patch(task.id, { targetChat: target });
            s.patch(target, { origin: task.chat });
            s.add(target, "system", task.goal, { task: task.id });
          }
          ensure(
            task.backend.startsWith("pi/") ||
              this.runtime.workerBackends().includes(task.backend),
            "这位助手暂时无法在后台执行任务，请更换助手。",
          );
          const tools = registry(this, task.chat, runId, ctrl.signal, {
            worker: task,
            budget,
          });
          const out = await this.runtime.run({
            runId,
            budget,
            backend: task.backend,
            allowWeb: task.access.web,
            input: task.goal,
            signal: ctrl.signal,
            permission: async () => false,
            context: {
              source: "worker",
              ...clock(s),
              title: task.title,
              files: task.files.map((id: string) => ({
                id,
                title: s.need(id, "file").title,
                text: undefined,
              })),
              checkpoint: task.checkpoint,
              instructions,
            },
            delta: () => {},
            tools,
          });
          ctrl.signal.throwIfAborted();
          const latest = s.need(task.id);
          const question = latest.question;
          const delivery = latest.submission?.summary || out;
          const files =
            latest.submission?.files ??
            s
              .all("file", task.chat)
              .filter((f) => f.runId === runId)
              .map((f) => f.id);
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
            const body = question || delivery;
            s.add(task.chat, "system", `${task.title}\n${body}`, {
              task: task.id,
              topic: task.topic,
              files,
            });
            if (target !== task.chat)
              s.add(target, "assistant", body, { task: task.id });
            if (task.notify !== "none")
              s.inbox(task.chat, task.title, body.slice(0, 500), {
                task: task.id,
              });
          });
        },
      },
    );
    if (!executed && s.need(task.id).status === "running")
      finishTask(s, task.id, "needs_review", {
        progress: "已交由规则处理，请核对结果",
      });
  } catch (e) {
    if (s.need(task.id).status === "running") {
      finishTask(s, task.id, "failed", { error: err(e) });
      s.inbox(task.chat, "任务未完成 · " + task.title, err(e), {
        task: task.id,
      });
    }
  } finally {
    ctrl.abort();
    this.active.delete(task.id);
    setImmediate(() => this.drain());
  }
}
