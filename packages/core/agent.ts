import { resolveConversationModel } from "../context/modelSettings.ts";
import { resolveContextDecision } from "../context/contextDecision.ts";
import type { Request } from "../runtimes/index.ts";
import { capabilities } from "../runtimes/capabilities.ts";
import { externalProgress } from "../runtimes/progress.ts";
import { Subagents } from "../execution/subagents.ts";
import { primaryRunContext } from "../execution/context.ts";
import { conversationSession } from "../runtimes/session.ts";
import { defaultPermission, isReadOnly } from "../contracts/permissions.ts";
import { nativePermission } from "../policy/native.ts";
import { blackboard } from "../autonomy/index.ts";
import { Budget } from "./budget.ts";
import { enqueue, type AgentEvent } from "../events/index.ts";
import { err } from "./problem.ts";
import type { Life } from "./life.ts";
import { registry } from "../tools/index.ts";
import { turnWorkspace } from "../tools/guidance.ts";
import { isUserSource, type Item, type Message } from "../contracts/index.ts";
import type { RunContext } from "../contracts/run.ts";
import { ensure } from "../storage/index.ts";

export function canQueueAgent(work: Life, conversationId: string, agent?: string) {
  const conversation = work.s.need(conversationId, "conversation");
  if (conversation.archived) return false;
  if (agent) return capabilities(agent).background;
  return !!capabilities(
    conversation.backend || work.s.prefs()["agent.default"],
  ).background;
}

export function replyScope(work: Life, message: Message) {
  const conversation = work.s.need(message.conversationId, "conversation");
  const resolved = resolveConversationModel(work.s.prefs(), conversation);
  return {
    conversation,
    message,
    backend: resolved.backend,
    interactive: isUserSource(message.source),
    readOnly: isReadOnly(conversation.permission),
  };
}

export async function agentReply(
  work: Life,
  message: Message,
  run: Item,
  runContext: RunContext,
  signal: AbortSignal,
  stream: { text: string },
  options: {
    backend: string;
    instructions?: string;
    branch?: string;
    model?: string;
    effort?: string;
    isolated?: boolean;
  },
) {
  const { s } = work;
  const conversation = s.need(message.conversationId, "conversation");
  const interactive = isUserSource(message.source);
  const isolated = !!options.isolated;
  const resolved = resolveConversationModel(
    s.prefs(),
    conversation,
    options.backend,
  );
  const backend = resolved.backend;
  const model = options.model ?? resolved.model;
  const effort = options.effort ?? resolved.effort;
  const current = s.need(conversation.id, "conversation");
  ensure(
    !current.archived && current.agentRevision === conversation.agentRevision,
    "Assistant or permissions updated; start the request again",
    409,
  );
  if (message.source === "automation" && !capabilities(backend).background) {
    s.inbox(conversation.id, "需要处理", message.text);
    return;
  }
  s.patch(run.id, { backend, model: model ?? undefined, effort: effort ?? undefined });
  const budget = new Budget(
    s,
    run.id,
    conversation.id,
    interactive ? "interactive" : "autonomous",
  );
  const contextKind = interactive
    ? "conversation"
    : message.source === "delegate"
      ? "delegate"
      : "automation";
  const subagents = new Subagents(work, runContext, {
    depth: 0,
    modelCarrier: {
      backend: conversation.backend ?? backend,
      model: conversation.model ?? model,
      effort: conversation.effort ?? effort,
    },
  });
  const tools = registry(work, runContext, signal, {
    subagents,
    budget,
  });
  const decision = resolveContextDecision(
    work,
    conversation.id,
    {
      ...blackboard(s, conversation.id, Date.now(), true),
      context: { kind: contextKind, hasTaskReport: !!message.meta.taskReport },
      event: message,
    },
    tools,
  );
  const { saveHistory, timeline, ...assembled } = work.conversations.context(
    message,
    decision.fields,
    decision.injectMemories,
    work.runtime.window(backend),
  );
  const workspaceContext = await turnWorkspace(work, runContext, signal);
  const context = {
    ...assembled,
    extra: decision.extra,
    instructions: options.instructions,
    skills: decision.skills,
    ...workspaceContext,
  };
  s.patch(run.id, {
    backend,
    context: {
      sources: [
        ...new Set(
          (assembled.history ?? []).map((row) => row.id).filter(Boolean),
        ),
      ],
      files: assembled.files.map((file) => file.title),
      size: JSON.stringify(context).length,
    },
  });
  const session =
    interactive && timeline && !isolated
      ? conversationSession(
          s,
          message,
          conversation,
          backend,
          context,
          tools,
          decision.fields,
          work.runtime.scope(backend),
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
              work.steering.set(run.id, handler);
              subagents.listen(handler);
            }
          : undefined,
      backend,
      selection: {
        model,
        effort,
        permission: runContext.mode ?? defaultPermission,
      },
      allowWeb: runContext.capability.web,
      codemode: interactive && runContext.capability.writeIdentity,
      input: message.text || "Please check the attachment",
      context,
      tools,
      signal,
      permission: nativePermission(work, runContext, signal),
      progress: externalProgress(s, run),
      delta: (delta) => {
        if (signal.aborted) return;
        stream.text += delta;
        s.events.emit("delta", {
          conversationId: conversation.id,
          id: run.id,
          delta,
        });
      },
    };
    let output = "";
    while (true) {
      output = await work.runtime.run(request);
      signal.throwIfAborted();
      if (!subagents.outstanding.length) break;
      work.steering.delete(run.id);
      request.input = await subagents.followUp(signal);
      request.context = {
        ...context,
        previousGoal: message.text,
        previousResult: output,
      };
    }
    const files = s
      .all("file", conversation.id)
      .filter((file) => file.runId === run.id)
      .map((file) => file.id);
    return s.tx(() => {
      if (!isolated) s.updateMessage(message.id, "done");
      const response = s.add(
        conversation.id,
        "assistant",
        output,
        {
          replyTo: message.id,
          runId: run.id,
          backend,
          files,
        },
        backend,
      );
      s.patch(run.id, { response: response.id });
      session?.commit(response.seq, run.id);
      const parentConversationId =
        conversation.originConversationId ?? conversation.parentId;
      if (parentConversationId && message.source === "delegate")
        enqueue(s, String(parentConversationId), {
          kind: "conversation.replied",
          id: response.id,
          source: "delegate",
          title: conversation.title,
          notice: {
            title: conversation.title,
            body: output.slice(0, 320),
            links: [
              {
                kind: "conversation",
                conversationId: conversation.id,
                label: "前往对话",
              },
            ],
          },
        });
      return response;
    });
  } finally {
    subagents.listen();
    await subagents.close();
    session?.dispose();
  }
}

export async function automatedReply(
  work: Life,
  conversationId: string,
  text: string,
  event: AgentEvent,
  agent: string | undefined,
  signal: AbortSignal,
  model?: string,
  effort?: string,
) {
  const { s } = work;
  const conversation = s.need(conversationId, "conversation");
  const backend =
    agent ?? conversation.backend ?? s.prefs()["agent.default"];
  ensure(
    canQueueAgent(work, conversationId, backend),
    "Choose an assistant that supports background runs for automation",
  );
  const message = s.add(
    conversationId,
    "user",
    text,
    {
      cause: event.id,
      correlationId: event.correlationId,
      agent,
      ...(model ? { model } : {}),
      ...(effort ? { effort } : {}),
    },
    "automation",
    "running",
  );
  const run = s.put("run", {
    role: "primary",
    conversationId,
    messageId: message.id,
    title: text.slice(0, 70),
    status: "running",
    backend,
    ...(model ? { model } : {}),
    ...(effort ? { effort } : {}),
    source: "automation",
  });
  const runContext = primaryRunContext(work, conversationId, {
    runId: run.id,
    message,
    source: "automation",
  });
  await work.checkAction(
    runContext,
    "agent_run",
    { source: event.source, event: event.kind, agent },
    signal,
    { effect: "read" },
  );
  signal.throwIfAborted();
  const stop = () => s.updateMessage(message.id, "cancelled");
  signal.addEventListener("abort", stop, { once: true });
  try {
    const response = await agentReply(
      work,
      message,
      run,
      runContext,
      signal,
      { text: "" },
      { backend, model, effort },
    );
    signal.throwIfAborted();
    s.updateMessage(message.id, "done");
    if (s.get(run.id)?.status === "running")
      s.patch(run.id, { status: "completed" });
    return response?.text;
  } catch (error) {
    if (!signal.aborted) {
      s.updateMessage(message.id, "failed");
      if (s.get(run.id)?.status === "running")
        s.patch(run.id, { status: "failed", error: err(error) });
    }
    throw error;
  } finally {
    signal.removeEventListener("abort", stop);
  }
}
