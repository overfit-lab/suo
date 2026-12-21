import { executionChat } from "../context/projectScope.ts";
import { resolveChatModel } from "../context/modelSettings.ts";
import { saveRuleCooldowns } from "../behavior/cooldowns.ts";
import type { Request } from "../runtimes/index.ts";
import { capabilities } from "../runtimes/capabilities.ts";
import { externalProgress } from "../runtimes/progress.ts";
import { TaskLimit } from "../tasks/limits.ts";
import { ChildTurns } from "../tasks/children.ts";
import { conversationSession } from "../runtimes/session.ts";
import { defaultPermission, isReadOnly } from "../contracts/permissions.ts";
import { commandEffect, verdict } from "../permissions/mode.ts";
import { blackboard } from "../autonomy/index.ts";
import { Budget } from "./budget.ts";
import { enqueue, type AgentEvent } from "../events/index.ts";
import { err } from "./problem.ts";
import type { Life } from "./life.ts";
import { registry } from "../tools/index.ts";
import { turnWorkspace } from "../tools/guidance.ts";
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
  const chat = executionChat(work.s, message.chat);
  const resolved = resolveChatModel(work.s.prefs(), chat);
  return {
    chat,
    backend: resolved.backend,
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
  modelOverride?: string,
  effortOverride?: string,
) {
  const s = this.s;
  const { interactive, readOnly } = scope;
  const resolved = resolveChatModel(s.prefs(), scope.chat, backend);
  const chat: Item = {
    ...scope.chat,
    backend: resolved.backend,
    model: modelOverride ?? resolved.model,
    effort: effortOverride ?? resolved.effort,
  };
  const current = replyScope(this, m);
  ensure(
    !current.chat.archived &&
      current.backend === scope.backend &&
      current.chat.agentRevision === chat.agentRevision,
    "Assistant or permissions updated; start the request again",
    409,
  );
  if (m.source === "automation" && !capabilities(backend).background) {
    s.inbox(chat.id, "需要处理", m.text);
    return;
  }
  const selection = {
    model: resolved.model,
    effort: resolved.effort,
    permission: interactive || readOnly ? chat.permission : null,
  };
  const budget = new Budget(
    s,
    run.id,
    chat.id,
    interactive ? "interactive" : "autonomous",
  );
  const contextKind = interactive
    ? "chat"
    : m.source === "delegate"
      ? "delegate"
      : "automation";
  const decision = this.tree.decide("context", "message", m.chat, {
    ...blackboard(s, m.chat, Date.now(), true),
    context: { kind: contextKind, hasTaskReport: !!m.meta.taskReport },
    event: m,
  });
  for (const { rule, result } of decision.selected) {
    saveRuleCooldowns(s, m.chat, rule, result.touched);
    s.patch(rule.id, { hits: (rule.hits || 0) + 1, lastHit: Date.now() });
  }
  const injectActions = decision.actions.filter(
    (node) => node.type === "inject",
  );
  const injectMemories = injectActions.flatMap((node) => node.memory || []);
  const { saveHistory, timeline, ...ctx } = this.chats.context(
    m,
    decision.fields,
    injectMemories,
    this.runtime.window(backend),
  );
  const extra = injectActions
    .map((node) => node.text)
    .filter((text): text is string => !!text);
  const children = new ChildTurns(this, chat.id);
  const tools = registry(this, chat.id, run.id, signal, {
    children,
    backend,
    limited: !interactive,
    budget,
    readOnly,
  });
  const skills =
    decision.fields.includes("skills") &&
    tools.skill_run &&
    !tools.skill_run.external
      ? s
          .byStatus("skill", "effective")
          .filter((skill) => skill.enabled)
          .slice(-10)
          .map(({ id, title, description }) => ({
            id,
            title,
            description: description.slice(0, 80),
          }))
      : undefined;
  const context = {
    ...ctx,
    extra,
    instructions,
    skills,
    ...(await turnWorkspace(s, tools, signal)),
  };
  s.patch(run.id, {
    backend,
    context: {
      sources: [
        ...new Set(
          (ctx.history ?? []).map((row) => row.id).filter(Boolean),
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
    const request: Request = {
      session: session?.binding,
      runId: run.id,
      budget,
      saveHistory,
      onSteer:
        interactive && !isolated
          ? (handler) => {
              this.steering.set(run.id, handler);
              children.listen(handler);
            }
          : undefined,
      backend,
      selection,
      allowWeb: interactive,
      input: m.text || "Please check the attachment",
      context,
      tools,
      signal,
      permission: async ({ title, kind, rawInput }) => {
        if (!interactive) return false;
        const mode = s.need(chat.id, "chat").permission || defaultPermission;
        const readKind =
          kind === "read" ||
          kind === "search" ||
          kind === "think" ||
          kind === "fetch";
        if (mode === "plan" || readOnly) return readKind;
        if (mode === "full" || readKind) return true;
        if (mode === "auto") {
          if (kind === "delete") {
            return this.nativeApproval(
              chat.id,
              title,
              { runId: run.id, kind, args: rawInput },
              signal,
            );
          }
          if (kind === "execute") {
            const cmd =
              rawInput &&
              typeof rawInput === "object" &&
              "command" in rawInput &&
              typeof (rawInput as { command?: unknown }).command === "string"
                ? (rawInput as { command: string }).command
                : undefined;
            const dir = context.workspace?.directory ?? s.home;
            if (cmd && verdict(mode, commandEffect(s, dir, cmd)) !== "allow") {
              return this.nativeApproval(
                chat.id,
                title,
                { runId: run.id, kind, args: rawInput },
                signal,
              );
            }
          }
          return true;
        }
        return this.nativeApproval(
          chat.id,
          title,
          { runId: run.id, kind, args: rawInput },
          signal,
        );
      },
      progress: externalProgress(s, run),
      delta: (delta) => {
        if (signal.aborted) return;
        stream.text += delta;
        this.s.events.emit("delta", { chat: chat.id, id: run.id, delta });
      },
    };
    let text: string;
    while (true) {
      text = await this.runtime.run(request);
      signal.throwIfAborted();
      if (!children.outstanding.length) break;
      children.listen();
      this.steering.delete(run.id);
      request.input = await children.followUp(signal);
      request.context = {
        ...context,
        previousGoal: m.text,
        previousResult: text,
      };
    }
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
          backend,
          files,
        },
        backend,
      );
      s.patch(run.id, { response: response.id });
      session?.commit(response.seq, run.id);
      if (chat.origin && m.source === "delegate")
        enqueue(s, chat.origin, {
          kind: "chat.replied",
          id: response.id,
          source: "delegate",
          title: chat.title,
          notice: {
            title: chat.title,
            body: text.slice(0, 320),
            targetChat: chat.id,
          },
        });
      return response;
    });
  } finally {
    children.listen();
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
  model?: string,
  effort?: string,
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
        model,
        effort,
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
  const stop = () =>
    work.s.patch(run.id, {
      status:
        signal.reason instanceof TaskLimit ? signal.reason.status : "cancelled",
    });
  signal.addEventListener("abort", stop, { once: true });
  try {
    if (message.source === "delegate")
      work.s.updateMessage(message.id, "running", { runId: run.id });
    const response = await execute(run);
    signal.throwIfAborted();
    if (work.s.need(run.id).status === "running")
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
  model?: string,
  effort?: string,
) {
  const backend =
    agent ?? work.s.need(chat).backend ?? work.s.prefs()["agent.default"];
  ensure(
    canQueueAgent(work, chat, backend),
    "Choose an assistant that supports background runs for automation",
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
    const response = await branchReply(
      work,
      message,
      backend,
      signal,
      undefined,
      undefined,
      undefined,
      model,
      effort,
    );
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
