import { resolveConversationModel } from "../context/modelSettings.ts";
import { resolveContextDecision } from "../context/contextDecision.ts";
import type { Request } from "../runtimes/index.ts";
import { capabilities } from "../runtimes/capabilities.ts";
import { externalProgress } from "../runtimes/progress.ts";
import { Subagents } from "../tasks/subagents.ts";
import {
  replyPart,
  requestModelTurn,
  type RunStream,
  waitForStoreEvent,
} from "../tasks/runs.ts";
import { conversationSession } from "../runtimes/conversationSession.ts";
import { defaultPermission, isReadOnly } from "../contracts/permissions.ts";
import { nativePermission } from "../policy/native.ts";
import { blackboard } from "../autonomy/index.ts";
import { Budget } from "../autonomy/budget.ts";
import {
  dispatchTask,
  triggerFor,
  cancelTriggeredRun,
  returnResult,
} from "../tasks/triggers.ts";
import { type AgentEvent } from "../events/index.ts";
import type { Life } from "./life.ts";
import { registry } from "../tools/index.ts";
import { turnWorkspace } from "../context/guidance.ts";
import { isUserSource, type Item, type Message } from "../contracts/index.ts";
import type { RunContext } from "../contracts/run.ts";
import { isSilentReply, replySeparator } from "../contracts/events.ts";
import { ensure } from "../storage/index.ts";
import { generateConversationTitle } from "./titleGeneration.ts";

export function canQueueAgent(
  work: Life,
  conversationId: string,
  agent?: string,
) {
  const conversation = work.s.need(conversationId, "conversation");
  if (conversation.archived) return false;
  if (agent) return capabilities(agent).background;
  return !!capabilities(conversation.backend || work.s.prefs()["agent.default"])
    .background;
}

export function replyScope(work: Life, message: Message) {
  const conversation = work.s.need(message.conversationId, "conversation");
  const resolved =
    message.meta.target ??
    resolveConversationModel(work.s.prefs(), conversation);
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
  const resolved =
    message.meta.target?.backend === options.backend
      ? message.meta.target
      : resolveConversationModel(s.prefs(), conversation, options.backend);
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
  s.patch(run.id, {
    backend,
    model: model ?? undefined,
    effort: effort ?? undefined,
  });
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
      backend,
      model,
      effort,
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
  const { timeline, ...assembled } = work.conversations.context(
    message,
    decision.fields,
    decision.injectMemories,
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
    interactive && !isolated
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
          run.id,
        )
      : undefined;
  try {
    let firstChunk = true;
    const request: Request = {
      session: session?.binding,
      runId: run.id,
      budget,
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
      context: session?.context ?? context,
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
      session?.binding.accepted?.();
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
    if (
      !interactive &&
      message.source === "automation" &&
      !files.length &&
      isSilentReply(output)
    ) {
      s.tx(() => {
        if (!isolated) s.updateMessage(message.id, "done", { suppressed: true });
        s.patch(run.id, { silent: true });
      });
      return undefined;
    }
    const response = s.tx(() => {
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
      session?.commit(response.id);
      const parent = message.meta.returnTo;
      if (
        parent &&
        message.source === "delegate" &&
        s.get(parent.id)?.permission === parent.permission
      )
        returnResult(
          s,
          parent.id,
          conversation.id,
          response.id,
          conversation.title,
          output,
          parent.historyRevision,
        );
      return response;
    });
    if (interactive && !isolated) {
      void generateConversationTitle(work, {
        conversationId: conversation.id,
        messageId: message.id,
        userText: message.text,
        assistantText: output,
        fallbackBackend: backend,
      });
    }
    return response;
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
  ruleId?: string,
) {
  signal.throwIfAborted();
  ensure(
    canQueueAgent(work, conversationId, agent),
    "Choose an assistant that supports background runs for automation",
  );
  const run = dispatchTask(work, conversationId, {
    ...triggerFor(work.s, event, ruleId),
    goal: text,
    agent,
    model,
    effort,
    correlationId: event.correlationId,
  });
  work.scheduleDrain();
  while (true) {
    const current = work.s.need(run.id, "run");
    if (signal.aborted) {
      cancelTriggeredRun(work, run.id);
      signal.throwIfAborted();
    }
    if (current.status === "completed") return current.result;
    if (current.status === "cancelled") return;
    ensure(
      ["running", "queued"].includes(current.status),
      current.error || "任务需要确认",
    );
    await waitForStoreEvent(
      work.s,
      signal,
      (e) =>
        e.ref === run.id ||
        e.conversationId === run.conversationId ||
        e.type === "run.settled",
    );
  }
}
