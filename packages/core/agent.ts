import { resolveConversationModel } from "../context/modelSettings.ts";
import { resolveContextDecision } from "../context/contextDecision.ts";
import type { Request } from "../runtimes/index.ts";
import { capabilities } from "../runtimes/capabilities.ts";
import { externalProgress } from "../runtimes/progress.ts";
import { Subagents } from "../execution/subagents.ts";
import {
  createPrimaryRun,
  replyPart,
  requestModelTurn,
  type RunStream,
  waitForConversationTurn,
} from "../execution/runs.ts";
import { conversationSession } from "../runtimes/session.ts";
import { defaultPermission, isReadOnly } from "../contracts/permissions.ts";
import { nativePermission } from "../policy/native.ts";
import { blackboard } from "../autonomy/index.ts";
import { Budget } from "./budget.ts";
import { enqueue, type AgentEvent } from "../events/index.ts";
import type { Life } from "./life.ts";
import { registry } from "../tools/index.ts";
import { turnWorkspace } from "../tools/guidance.ts";
import { isUserSource, type Item, type Message } from "../contracts/index.ts";
import type { RunContext } from "../contracts/run.ts";
import { replySeparator } from "../contracts/events.ts";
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
  stream: RunStream,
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
    let firstChunk = true;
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
      delta: (chunk, startsReply) => {
        if (signal.aborted || !chunk) return;
        const offset = stream.text.length;
        const part = firstChunk || startsReply ? replyPart(stream) : undefined;
        if (part) stream.parts.push(part);
        const delta = firstChunk && offset ? replySeparator + chunk : chunk;
        firstChunk = false;
        stream.text += delta;
        s.events.emit("delta", {
          conversationId: conversation.id,
          id: run.id,
          offset,
          delta,
          part,
        });
      },
    };
    let output = "";
    let replyPrefix: string | undefined;
    while (true) {
      requestModelTurn(budget, backend);
      firstChunk = true;
      output = await work.runtime.run(request);
      signal.throwIfAborted();
      if (!subagents.outstanding.length) break;
      if (stream.text) replyPrefix = stream.text + replySeparator;
      work.steering.delete(run.id);
      request.input = await subagents.followUp(signal);
      request.context = {
        ...context,
        previousGoal: message.text,
        previousResult: output,
      };
    }
    const matchesStream = (replyPrefix ?? "") + output === stream.text;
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
          parts: matchesStream ? stream.parts : undefined,
          replyPrefix: matchesStream ? replyPrefix : undefined,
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
    "pending",
  );
  const { run, context: runContext, lifecycle, stream } = createPrimaryRun(
    work,
    { message, backend, model, effort, status: "queued", live: false },
  );
  const abortFromExternal = () => lifecycle.controller.abort(signal.reason);
  if (signal.aborted) abortFromExternal();
  else signal.addEventListener("abort", abortFromExternal, { once: true });
  try {
    while (true) {
      await waitForConversationTurn(work, conversationId, lifecycle.signal);
      lifecycle.signal.throwIfAborted();
      if (lifecycle.claim()) break;
    }
    await work.checkAction(
      runContext,
      "agent_run",
      { source: event.source, event: event.kind, agent },
      lifecycle.signal,
      { effect: "read" },
    );
    lifecycle.signal.throwIfAborted();
    const response = await agentReply(
      work,
      message,
      run,
      runContext,
      lifecycle.signal,
      stream,
      { backend, model, effort },
    );
    lifecycle.signal.throwIfAborted();
    lifecycle.complete(response?.id);
    return response?.text;
  } catch (error) {
    lifecycle.fail(error);
    if (lifecycle.signal.aborted && !signal.aborted) return;
    throw error;
  } finally {
    signal.removeEventListener("abort", abortFromExternal);
    lifecycle.cleanup();
  }
}
