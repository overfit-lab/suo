import { blackboard } from "../autonomy/index.ts";
import { saveRuleCooldowns } from "../behavior/cooldowns.ts";
import { generatedFiles } from "./reports.ts";
import { ChildTurns } from "./children.ts";
import { TaskLimit } from "./limits.ts";
import { workerSession } from "../runtimes/session.ts";
import { capabilities } from "../runtimes/capabilities.ts";
import { withChatRun } from "../core/agent.ts";
import { externalProgress } from "../runtimes/progress.ts";
import { clock, type TurnContext } from "../context/assembly.ts";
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
      const children = new ChildTurns(work, task.chat, task);
      const tools = registry(work, task.chat, callId, signal, {
        children,
        outcome: (result) => {
          outcome = result;
        },
        backend,
        worker: task,
        budget,
      });
      const decision = work.tree.decide("context", "message", task.chat, {
        ...blackboard(s, task.chat, Date.now(), true),
        context: { kind: "worker", taskId: task.id, hasTaskReport: false },
        event: {
          kind: "message",
          source: "worker",
          title: task.title,
          text: message.text,
          taskId: task.id,
          projectId: task.projectId,
        },
      });
      for (const { rule, result } of decision.selected) {
        saveRuleCooldowns(s, task.chat, rule, result.touched);
        s.patch(rule.id, { hits: (rule.hits || 0) + 1, lastHit: Date.now() });
      }
      const injectActions = decision.actions.filter(
        (node) => node.type === "inject",
      );
      const injectMemories = injectActions.flatMap((node) => node.memory || []);
      const extra = injectActions
        .map((node) => node.text)
        .filter((text): text is string => !!text);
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
      const context: TurnContext = {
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
        ...(extra.length ? { extra } : {}),
        ...(skills ? { skills } : {}),
        ...(decision.fields.includes("memory") || injectMemories.length
          ? work.memory.hot(task.chat, injectMemories)
          : {}),
        previousResult: task.previousResult,
        previousGoal: task.continuationAt
          ? task.goal.slice(0, task.continuationAt)
          : undefined,
      };
      let out = "";
      let input = message.text;
      let limit: TaskLimit | undefined;
      while (true) {
        if (!capabilities(backend).audited) budget.request();
        const session = workerSession(
          s,
          task,
          backend,
          context,
          tools,
          work.runtime.scope(backend),
          branch,
        );
        try {
          out = await work.runtime.run({
            session: session.binding,
            runId: callId,
            budget,
            backend,
            selection:
              task.model || task.effort
                ? { model: task.model, effort: task.effort }
                : undefined,
            allowWeb: task.access.web,
            input,
            progress: externalProgress(s, run),
            onSteer: (handler) => {
              children.listen(handler);
              if (!branch) work.steering.set(task.runId, handler);
            },
            signal,
            permission: async () => false,
            context,
            delta: () => {},
            tools,
          });
        } catch (error) {
          if (!(error instanceof TaskLimit)) throw error;
          if (!outcome.submission && !outcome.question) limit = error;
        } finally {
          children.listen();
          if (!branch) work.steering.delete(task.runId);
          session.dispose(
            signal.reason instanceof TaskLimit ||
              (!signal.aborted &&
                (task.delegated || !!limit || !!children.outstanding.length)),
          );
        }
        signal.throwIfAborted();
        if (
          limit ||
          outcome.submission ||
          outcome.question ||
          !children.outstanding.length
        )
          break;
        input = await children.followUp(signal);
        context.previousGoal = task.goal;
        context.previousResult = out;
      }
      const text = outcome.submission?.summary || out;
      const generated =
        outcome.submission?.files ?? generatedFiles(s, task, callId);
      const output = {
        text,
        files: generated,
        submitted:
          !!outcome.submission ||
          (!!(task.delegated || children.started) &&
            !!out &&
            !limit &&
            !outcome.question),
        limit,
        question: outcome.question,
      };
      if (limit) {
        s.patch(callId, { status: limit.status });
        return output;
      }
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
