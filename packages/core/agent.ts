import { capabilities } from "../runtimes/capabilities.ts";
import { externalProgress } from "../runtimes/progress.ts";
import { conversationSession } from "../runtimes/session.ts";
import { isReadOnly } from "../contracts/permissions.ts";
import { blackboard } from "../autonomy/index.ts";
import { Budget } from "./budget.ts";
import type { AgentEvent } from "../events/index.ts";
import { err } from "./problem.ts";
import type { Life } from "./life.ts";
import { registry } from "../tools/index.ts";
import { currentWorkspace, workspaceContext } from "../permissions/projects.ts";
import { isUserSource, type Item, type Message } from "../contracts/index.ts";
import { ensure } from "../storage/index.ts";
export function canQueueAgent(work: Life, chat: string, agent?: string) {
  const conversation = work.s.need(chat, "chat");
  if (conversation.archived) return false;
  if (agent) return capabilities(agent).background;
  if (
    capabilities(conversation.backend || work.s.prefs()["agent.default"])
      .background
  )
    return true;
  return work.tree.hasEventOverride(chat, "agent.requested");
}
export function replyScope(work: Life, message: Message) {
  const chat = work.s.need(message.chat, "chat");
  return {
    chat,
    backend: chat.backend || work.s.prefs()["agent.default"],
    interactive: isUserSource(message.source),
    readOnly: isReadOnly(chat.permission),
  };
}
export async function agentReply(
  this: Life,
  m: Message,
  run: Item,
  signal: AbortSignal,
  stream: { text: string },
  scope: ReturnType<typeof replyScope>,
  backend: string,
  instructions?: string,
  isolated = false,
  assignment?: Item,
) {
  const s = this.s;
  const { interactive, readOnly } = scope;
  const chat =
    backend === scope.backend
      ? scope.chat
      : { ...scope.chat, backend, model: null, effort: null };
  const current = replyScope(this, m);
  ensure(
    !current.chat.archived &&
      current.backend === scope.backend &&
      current.chat.agentRevision === chat.agentRevision,
    "助手或权限已更新，请重新发起请求",
    409,
  );
  if (m.source === "automation" && !capabilities(backend).background) {
    s.inbox(chat.id, "需要处理", m.text);
    return;
  }
  const selection = {
    model: chat.model,
    effort: chat.effort,
    permission: interactive || assignment || readOnly ? chat.permission : null,
  };
  const budget = new Budget(
    s,
    run.id,
    chat.id,
    assignment ? "background" : interactive ? "interactive" : "autonomous",
  );
  const decision = this.tree.decide("context", "message", m.chat, {
    ...blackboard(s, m.chat, Date.now(), true),
    event: m,
  });
  for (const { rule, result } of decision.selected) {
    this.tree.recordCooldowns(rule, m.chat, result.touched);
    s.patch(rule.id, { hits: (rule.hits || 0) + 1, lastHit: Date.now() });
  }
  const { saveHistory, timeline, ...ctx } = this.chats.context(
    m,
    decision.fields,
    decision.selected.flatMap(({ result }) =>
      result.plan.flatMap((node) => node.memory || []),
    ),
    this.runtime.window(backend),
  );
  const extra = decision.selected.flatMap((item) =>
    item.result.plan
      .map((node) => node.text)
      .filter((text): text is string => !!text),
  );
  const tools = registry(this, chat.id, run.id, signal, {
    backend,
    limited: !interactive && !assignment,
    worker: assignment,
    assignedFiles: assignment ? m.meta.files : undefined,
    budget,
    readOnly,
  });
  const skills =
    tools.skill_run && !tools.skill_run.external
      ? s
          .byStatus("skill", "effective", chat.id)
          .filter((skill) => skill.enabled)
          .slice(-10)
          .map(({ id, title, description }) => ({
            id,
            title,
            description: description.slice(0, 200),
          }))
      : undefined;
  const context = {
    ...ctx,
    ...(assignment && {
      title: assignment.title,
      previousResult: assignment.previousResult,
    }),
    extra,
    instructions,
    skills,
    workspace:
      tools.read && !tools.read.external
        ? workspaceContext(s, currentWorkspace(s, chat.id))
        : undefined,
  };
  s.patch(run.id, {
    backend,
    context: {
      topic: ctx.topic?.title,
      sources: [
        ...new Set(
          [
            ...(ctx.topic?.decisions || []).map((item: any) => item.source),
            ...(ctx.history ?? []).map((row) => row.id),
          ].filter(Boolean),
        ),
      ],
      files: ctx.files.map((f) => f.title),
      size: JSON.stringify(context).length,
    },
  });
  const session =
    interactive && timeline && !isolated
      ? conversationSession(
          s,
          m,
          chat,
          backend,
          context,
          tools,
          decision.fields,
          this.runtime.scope(backend),
          timeline,
        )
      : undefined;
  try {
    const text = await this.runtime.run({
      session: session?.binding,
      runId: run.id,
      budget,
      saveHistory,
      onSteer:
        assignment || (interactive && !isolated)
          ? (handler) => this.steering.set(assignment?.runId ?? run.id, handler)
          : undefined,
      backend,
      selection,
      allowWeb: assignment?.access.web ?? interactive,
      input: m.text || "请查看附件",
      context,
      tools,
      signal,
      permission: (title, details) =>
        readOnly || !interactive
          ? Promise.resolve(false)
          : this.nativeApproval(
              chat.id,
              title,
              { runId: run.id, args: details },
              signal,
            ),
      progress: externalProgress(s, run),
      delta: (delta) => {
        if (signal.aborted) return;
        stream.text += delta;
        if (!assignment)
          this.s.events.emit("delta", { chat: chat.id, id: run.id, delta });
      },
    });
    signal.throwIfAborted();
    const files = s
      .all("file", chat.id)
      .filter((file) => file.runId === run.id)
      .map((file) => file.id);
    return s.tx(() => {
      if (!isolated) s.updateMessage(m.id, "done");
      const response = s.add(
        m.chat,
        "assistant",
        text,
        {
          replyTo: m.id,
          runId: run.id,
          topic: m.meta.topic,
          backend,
          files,
          task: assignment?.id,
        },
        backend,
      );
      s.patch(run.id, { response: response.id });
      session?.commit(response.seq, run.id);
      if (chat.origin && m.source === "delegate")
        s.inbox(chat.origin, chat.title, text.slice(0, 320), {
          targetChat: chat.id,
        });
      return response;
    });
  } finally {
    session?.dispose();
  }
}

export async function branchReply(
  work: Life,
  message: Message,
  backend: string,
  signal: AbortSignal,
  instructions?: string,
  parentRun?: string,
  branch?: string,
  assignment?: Item,
) {
  return withChatRun(
    work,
    message,
    backend,
    signal,
    parentRun,
    branch,
    async (run) =>
      agentReply.call(
        work,
        message,
        run,
        signal,
        { text: "" },
        replyScope(work, message),
        backend,
        instructions,
        true,
        assignment,
      ),
  );
}

export async function withChatRun<Result>(
  work: Life,
  message: Message,
  backend: string,
  signal: AbortSignal,
  parentRun: string | undefined,
  branch: string | undefined,
  execute: (run: Item) => Promise<Result>,
  activityChat = message.chat,
) {
  signal.throwIfAborted();
  const run = work.s.put("run", {
    activityChat,
    taskId: message.meta.task,
    chat: message.chat,
    messageId: message.id,
    title: message.text.slice(0, 70),
    parentRun,
    branch,
    status: "running",
    backend,
  });
  const stop = () => work.s.patch(run.id, { status: "cancelled" });
  signal.addEventListener("abort", stop, { once: true });
  try {
    if (message.source === "delegate")
      work.s.updateMessage(message.id, "running", { runId: run.id });
    const response = await execute(run);
    signal.throwIfAborted();
    work.s.patch(run.id, { status: "completed" });
    return response;
  } catch (error) {
    if (!signal.aborted)
      work.s.patch(run.id, { status: "failed", error: err(error) });
    throw error;
  } finally {
    signal.removeEventListener("abort", stop);
  }
}

export async function automatedReply(
  work: Life,
  chat: string,
  text: string,
  event: AgentEvent,
  agent: string | undefined,
  signal: AbortSignal,
) {
  const backend =
    agent ?? work.s.need(chat).backend ?? work.s.prefs()["agent.default"];
  ensure(
    canQueueAgent(work, chat, backend),
    "请为自动化选择支持后台运行的助手",
  );
  await work.checkAction(
    chat,
    "agent_run",
    { source: event.source, event: event.kind, agent: backend },
    signal,
  );
  signal.throwIfAborted();
  const message = work.s.add(
    chat,
    "user",
    text,
    { cause: event.id, correlationId: event.correlationId },
    "automation",
    "running",
  );
  const stop = () => work.s.updateMessage(message.id, "cancelled");
  signal.addEventListener("abort", stop, { once: true });
  try {
    const response = await branchReply(work, message, backend, signal);
    signal.throwIfAborted();
    work.s.updateMessage(message.id, "done");
    return response?.text;
  } catch (error) {
    if (!signal.aborted) work.s.updateMessage(message.id, "failed");
    throw error;
  } finally {
    signal.removeEventListener("abort", stop);
  }
}
