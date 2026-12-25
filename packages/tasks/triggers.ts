import type { Item } from "../contracts/index.ts";
import { taskTarget, type TaskTarget } from "../contracts/tasks.ts";
import type { TaskHost } from "./types.ts";
import type { AgentEvent } from "../events/index.ts";
import { enqueue } from "../events/index.ts";
import { digest, ensure, uid, type Store } from "../storage/index.ts";

export type Trigger = {
  kind: "manual" | "once" | "recurring" | "event";
  sourceId: string;
};

export function targetConversation(
  work: TaskHost,
  owner: string,
  title: string,
  target: TaskTarget,
) {
  const current = work.s.need(owner, "conversation");
  ensure(!current.archived, "请先恢复目标对话", 409);
  if (target === "current") return current;
  ensure(current.visibility === "private", "请在私人对话中创建任务分叉", 403);
  return work.conversations.new(
    {
      title: title.slice(0, 120),
      forkFrom: { conversationId: owner },
      backend: current.backend || undefined,
    },
    "task",
  );
}

export function triggerFor(store: Store, event: AgentEvent, rule?: string) {
  const schedule =
    event.kind === "schedule.due" && typeof event.scheduleId === "string"
      ? store.get(event.scheduleId)
      : undefined;
  const trigger: Trigger =
    schedule?.scheduleKind === "task" && !rule
      ? {
          kind: schedule.repeat === "once" ? "once" : "recurring",
          sourceId: schedule.id,
        }
      : { kind: "event", sourceId: rule ?? event.kind };
  return {
    trigger,
    triggerId: event.id,
    target: taskTarget.parse(schedule?.target),
  };
}

interface Dispatch {
  trigger: Trigger;
  triggerId: string;
  target: TaskTarget;
  goal: string;
  title?: string;
  agent?: string;
  model?: string;
  effort?: string;
  correlationId?: string;
  taskId?: string;
  continueIn?: string;
  source?: "automation" | "delegate";
}

export function dispatchTask(work: TaskHost, owner: string, input: Dispatch) {
  const { s: store } = work;
  const {
    trigger,
    triggerId,
    target,
    goal,
    agent,
    model,
    effort,
    correlationId,
  } = input;
  const taskId = input.taskId ?? "task_" + digest([owner, trigger.sourceId]);
  const runId = "run_" + digest([taskId, triggerId]);
  return store.tx(() => {
    const existing = store.get(runId);
    if (existing) return existing;
    const title = (input.title || goal).slice(0, 120);
    const prior = store.get(taskId);
    const conversation = input.continueIn
      ? store.need(input.continueIn, "conversation")
      : targetConversation(work, owner, title, target);
    if (input.continueIn)
      ensure(
        prior?.conversationId === owner &&
          prior.lastConversationId === conversation.id &&
          (owner === conversation.id || conversation.parentId === owner),
        "请确认任务的目标对话",
        409,
      );
    const submission = work.conversations.send(
      conversation.id,
      {
        text: goal,
        clientMessageId: runId + "_input",
      },
      input.source ?? "automation",
      { cause: triggerId, correlationId, agent, model, effort, taskId, runId },
    );
    const message = store.msg(submission.messageId);
    store.put(
      "task",
      {
        title,
        goal: input.continueIn ? prior!.goal : goal,
        conversationId: owner,
        origin: { conversationId: owner },
        trigger,
        target,
        agent,
        model,
        effort,
        backend: message.meta.target.backend,
        executor: "conversation",
        attempt: (prior?.attempt ?? 0) + 1,
        status: prior?.status === "running" ? "running" : "queued",
        runId,
        lastConversationId: conversation.id,
        files: [],
        notify: "none",
        closed: false,
      },
      taskId,
    );
    return store.put(
      "run",
      {
        role: "primary",
        taskId,
        triggerId,
        conversationId: conversation.id,
        source: message.source,
        ownerRevision: store.need(owner).historyRevision,
        title,
        goal,
        status: "queued",
        messageId: message.id,
        ...message.meta.target,
      },
      runId,
    );
  });
}

export function settleTriggeredTask(store: Store, run: Item) {
  if (run.role !== "primary" || !run.taskId) return;
  const task = store.get(run.taskId);
  if (!task) return;
  const response = run.response && store.findMessage(run.response);
  const pending = store.db
    .prepare(
      `SELECT id FROM items WHERE kind='run' AND json_extract(payload,'$.taskId')=?
    AND json_extract(payload,'$.role')='primary' AND json_extract(payload,'$.status') IN ('running','queued') ORDER BY json_extract(payload,'$.status') DESC,rowid LIMIT 1`,
    )
    .get(task.id);
  const active = pending ? store.get(String(pending.id)) : undefined;
  const result = response?.role === "assistant" ? response.text : undefined;
  store.patch(run.id, { result });
  store.patch(task.id, {
    status: active?.status ?? run.status,
    runId: active?.id ?? run.id,
    result,
    error: run.error,
    progress: "",
    lastConversationId: active?.conversationId ?? run.conversationId,
  });
  if (
    result &&
    task.conversationId !== run.conversationId &&
    store.get(task.conversationId)
  )
    returnResult(
      store,
      task.conversationId,
      run.conversationId,
      run.id,
      run.title,
      result,
      run.ownerRevision,
    );
}

export function returnResult(
  store: Store,
  owner: string,
  target: string,
  id: string,
  title: string,
  body: string,
  ownerRevision?: number,
) {
  const source = store.get(target);
  const destination = store.get(owner);
  if (
    !source ||
    !destination ||
    destination.archived ||
    (ownerRevision !== undefined &&
      destination.historyRevision !== ownerRevision) ||
    source.parentId !== owner ||
    source.visibility !== destination.visibility ||
    source.projectId !== destination.projectId
  )
    return;
  enqueue(store, owner, {
    kind: "conversation.replied",
    id,
    source: "delegate",
    title,
    notice: {
      title,
      body: body.slice(0, 320),
      links: [
        { kind: "conversation", conversationId: target, label: "前往对话" },
      ],
    },
  });
}

export function cancelTriggeredRun(work: TaskHost, id: string) {
  const run = work.s.need(id, "run");
  if (run.status === "running") work.active.get(run.id)?.abort();
  else if (run.status === "queued")
    work.s.tx(() => {
      work.s.updateMessage(run.messageId, "cancelled");
      settleTriggeredTask(work.s, work.s.patch(id, { status: "cancelled" }));
    });
}

export function controlTriggeredTask(
  work: TaskHost,
  task: Item,
  operation: string,
  patch: Record<string, unknown>,
) {
  if (operation === "cancel") {
    const run = work.s.need(String(patch.runId ?? task.runId), "run");
    ensure(run.taskId === task.id, "请选择当前任务的执行记录", 403);
    cancelTriggeredRun(work, run.id);
  } else if (operation === "complete") {
    ensure(task.status === "needs_review", "请选择待确认的任务", 409);
    work.s.patch(task.runId, { status: "completed" });
    return work.s.patch(task.id, { status: "completed", error: null });
  } else {
    ensure(
      ["start", "continue", "retry", "resume", "send"].includes(operation),
      "请选择有效的任务操作",
    );
    const note = typeof patch.note === "string" ? patch.note.trim() : "";
    if (operation === "send") ensure(note, "请输入补充要求");
    dispatchTask(work, task.conversationId, {
      trigger: task.trigger,
      triggerId: uid("manual"),
      taskId: task.id,
      target: task.target,
      continueIn: task.lastConversationId,
      goal:
        operation === "send"
          ? note
          : [task.goal, note].filter(Boolean).join("\n"),
      title: task.title,
      agent: task.agent,
      model: task.model,
      effort: task.effort,
      source: work.s.get(task.runId)?.source,
    });
    work.scheduleDrain();
  }
  return work.s.need(task.id);
}
