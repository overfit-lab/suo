import { capabilities } from "../runtimes/capabilities.ts";
import { withChatRun } from "../core/agent.ts";
import { externalProgress } from "../runtimes/progress.ts";
import { clock } from "../context/assembly.ts";
import { checkpointForAgent } from "../context/agentView.ts";
import { Budget } from "../core/budget.ts";
import { registry } from "../tools/index.ts";
import { turnWorkspace } from "../tools/guidance.ts";
import type { Item, Message } from "../contracts/index.ts";
import type { Life } from "../core/life.ts";

export function workerReply(
  work: Life,
  task: Item,
  message: Message,
  backend: string,
  instructions: string | undefined,
  signal: AbortSignal,
  branch?: string,
) {
  const { s } = work;
  const target = message.chat;
  return withChatRun(
    work,
    message,
    backend,
    signal,
    task.runId,
    branch,
    async (run) => {
      const callId = run.id;
      const budget = new Budget(s, callId, target, "background", task.id);
      let outcome: {
        submission?: { summary: string; files?: string[] };
        question?: string;
      } = {};
      const tools = registry(work, task.chat, callId, signal, {
        outcome: (result) => {
          outcome = result;
        },
        backend,
        worker: task,
        budget,
      });
      if (!capabilities(backend).audited) budget.request();
      const out = await work.runtime.run({
        runId: callId,
        budget,
        backend,
        selection: task.model ? { model: task.model } : undefined,
        allowWeb: task.access.web,
        input: message.text,
        progress: externalProgress(s, run),
        onSteer: branch
          ? undefined
          : (handler) => work.steering.set(task.runId, handler),
        signal,
        permission: async () => false,
        context: {
          source: "worker",
          ...(await turnWorkspace(s, tools, signal)),
          ...clock(s),
          title: task.title,
          files: task.files.map((id: string) => ({
            id,
            title: s.need(id, "file").title,
            text: undefined,
          })),
          checkpoint: checkpointForAgent(task.checkpoint),
          instructions,
          previousResult: task.previousResult,
          previousGoal: task.continuationAt
            ? task.goal.slice(0, task.continuationAt)
            : undefined,
        },
        delta: () => {},
        tools,
      });
      signal.throwIfAborted();
      const text = outcome.submission?.summary || out;
      const generated =
        outcome.submission?.files ??
        s
          .all("file", task.chat)
          .filter((file) => file.runId === callId)
          .map((f) => f.id);
      const output = {
        text,
        files: generated,
        submitted: !!outcome.submission,
        question: outcome.question,
      };
      s.tx(() => {
        const reply = s.add(
          target,
          "assistant",
          outcome.question || text,
          {
            task: task.id,
            replyTo: message.id,
            runId: callId,
            backend,
            files:
              task.relation === "worker"
                ? []
                : generated.map((file) =>
                    work.chats.copyFile(file, task.chat, target),
                  ),
          },
          backend,
        );
        s.patch(callId, { response: reply.id });
      });

      return output;
    },
    task.chat,
  );
}
