import { blackboard } from "../autonomy/index.ts";
import { resolveContextDecision } from "../context/contextDecision.ts";
import { generatedFiles } from "./reports.ts";
import {
  TaskLimit,
  beginBudget,
  newTurn,
  type BudgetTimer,
} from "../autonomy/limits.ts";
import {
  RunLifecycle,
  finalizeOwnerWorkspaces,
  requestModelTurn,
  sessionSurvivesTurn,
} from "./runs.ts";
import { nextTaskStatusAfterRun } from "../contracts/tasks.ts";
import { workerSession } from "../runtimes/session.ts";
import { capabilities } from "../runtimes/capabilities.ts";
import { externalProgress } from "../runtimes/progress.ts";
import { nativePermission } from "../policy/native.ts";
import { clock, type TurnContext } from "../context/assembly.ts";
import { checkpointForAgent } from "../context/agentView.ts";
import { Budget } from "../autonomy/budget.ts";
import { turnWorkspace } from "../context/guidance.ts";
import { Subagents, type FollowUpEntry } from "./subagents.ts";
import { finishTask } from "./outcomes.ts";
import { ensure, uid } from "../storage/index.ts";
import { err } from "../shared/primitives.ts";
import type { Item } from "../contracts/index.ts";
import type { RunContext } from "../contracts/run.ts";
import type { TaskHost } from "./types.ts";

export interface WorkerOutcome {
  submission?: { summary: string; files?: string[] };
  question?: string;
}

export interface AttemptOutput {
  text: string;
  files: string[];
  submitted: boolean;
  limit?: TaskLimit;
  question?: string;
}

interface AttemptRequest {
  backend: string;
  instructions?: string;
  branch?: string;
  signal: AbortSignal;
  runId: string;
  attemptId: string;
  budgetTimer?: BudgetTimer;
}

export async function runWorker(work: TaskHost, task: Item) {
  const { s } = work;
  const runId = uid("run");
  const attemptId = uid("attempt");
  task = s.tx(() => {
    const existingFollowUps: FollowUpEntry[] = Array.isArray(task.followUps)
      ? task.followUps
      : [];
    const updated = s.patch(task.id, {
      status: "running",
      startedAt: Date.now(),
      runId,
      attemptId,
      attempt: (task.attempt ?? 0) + 1,
      progress: "Preparing input",
      result: null,
      artifacts: [],
      question: null,
      submission: null,
      followUps: existingFollowUps.map((item) => ({ ...item, consumed: true })),
    });
    s.put(
      "attempt",
      {
        conversationId: task.conversationId,
        taskId: task.id,
        runId,
        backend: task.backend,
        attempt: updated.attempt,
        status: "running",
        files: task.files,
      },
      attemptId,
    );
    s.put(
      "run",
      {
        role: "worker",
        triggerId: attemptId,
        conversationId: task.conversationId,
        taskId: task.id,
        attemptId,
        projectId: task.projectId,
        workspaceId: task.workspaceId,
        title: task.title,
        backend: task.backend,
        model: task.model,
        effort: task.effort,
        authority: task.authority,
        mode: task.mode,
        capability: task.capability,
        status: "running",
        source: "worker",
      },
      runId,
    );
    return updated;
  });
  const lifecycle = RunLifecycle.register(work, {
    runId,
    conversationId: task.conversationId,
    live: task.target === "new",
    stream:
      task.target === "new"
        ? {
            id: runId,
            conversationId: task.conversationId,
            text: "",
            parts: [],
            afterSeq: s.need(task.conversationId).lastSeq,
          }
        : undefined,
  });
  const ctrl = lifecycle.controller;
  const outputs: AttemptOutput[] = [];
  let budgetTimer: BudgetTimer | undefined;
  try {
    budgetTimer = beginBudget(s, task, ctrl);
    lifecycle.onDispose(() => budgetTimer?.clear());
    work.tasks.verify(task);
    await work.fire(
      task.conversationId,
      {
        kind: "task.dispatched",
        ...(task.projectId ? { projectId: task.projectId } : {}),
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
          const latest = s.need(task.id, "task");
          const output = await workerTurn(work, latest, {
            backend,
            instructions,
            branch,
            signal,
            runId,
            attemptId,
            budgetTimer,
          });
          outputs.push(output);
          return output.text;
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
      const latestTask = s.patch(task.id, {
        question,
        submission: outputs.every((output) => output.submitted)
          ? { summary: delivery, files: generated }
          : null,
      });
      const files = [
        ...new Set([...(latestTask.previousArtifacts ?? []), ...generated]),
      ];
      const limit = outputs.find((output) => output.limit)?.limit;
      const unconsumed: FollowUpEntry[] = (
        Array.isArray(latestTask.followUps) ? latestTask.followUps : []
      ).filter((item: FollowUpEntry) => !item.consumed);
      if (
        limit &&
        (!unconsumed.length || limit.status === "cost_exhausted")
      ) {
        finishTask(s, task.id, limit.status, {
          progress: latestTask.checkpoint?.completed || "",
          result: delivery || null,
          artifacts: files,
          error: limit.message,
        });
        return;
      }
      if (unconsumed.length) {
        const previousResult = question || delivery;
        const followUpInput = unconsumed
          .map((item) => `Follow-up requirement: ${item.text}`)
          .join("\n\n");
        const previousGoal = String(latestTask.goal ?? "").replace(
          new RegExp(`(?:\\n\\nFollow-up requirement: [\\s\\S]*)$`),
          "",
        );
        s.tx(() => {
          s.patch(runId, {
            status: "completed",
            result: previousResult,
            artifacts: files,
          });
          s.patch(attemptId, {
            status: "completed",
            result: previousResult,
            artifacts: files,
            question,
          });
          s.patch(task.id, {
            status: "queued",
            ...newTurn(latestTask),
            previousResult,
            previousArtifacts: files,
            files: [...new Set([...latestTask.files, ...files])],
            previousGoal: previousGoal || latestTask.goal,
            pendingInput: followUpInput,
            progress: "Continuing with the follow-up requirement",
            runId: null,
            attemptId: null,
          });
        });
        work.scheduleDrain();
        return;
      }
      const status = question
        ? "waiting_input"
        : latestTask.submission
          ? "completed"
          : "needs_review";
      finishTask(s, task.id, status, {
        result: delivery,
        artifacts: files,
      });
    } else if (s.need(task.id).status === "running")
      finishTask(s, task.id, "needs_review", {
        progress: "Handled by a rule; check the result",
      });
  } catch (error) {
    if (s.need(task.id).status === "running") {
      const problem = ctrl.signal.aborted ? ctrl.signal.reason : error;
      if (problem instanceof TaskLimit) {
        const current = s.need(task.id);
        const files = [
          ...new Set([
            ...(current.previousArtifacts ?? []),
            ...generatedFiles(s, current, runId),
          ]),
        ];
        finishTask(s, task.id, problem.status, {
          error: problem.message,
          progress: current.checkpoint?.completed || "",
          artifacts: files,
        });
      } else if (problem instanceof Error && problem.name === "AbortError") {
        finishTask(s, task.id, "cancelled");
      } else if (ctrl.signal.aborted) {
        finishTask(s, task.id, "cancelled");
      } else {
        finishTask(s, task.id, "failed", { error: err(error) });
      }
    }
  } finally {
    const finalTask = s.get(task.id);
    const runRow = s.get(runId);
    if (
      finalTask?.runId === runId &&
      runRow?.kind === "run" &&
      ["queued", "running"].includes(String(runRow.status))
    ) {
      s.patch(runId, {
        status: nextTaskStatusAfterRun(String(finalTask.status)),
        error: finalTask.error ?? null,
        result: finalTask.result ?? null,
        artifacts: finalTask.artifacts ?? [],
        deadline: null,
      });
    }
    s.emit("task.updated", task.conversationId, task.id);
    lifecycle.cleanup();
    finalizeOwnerWorkspaces(work, { type: "task", id: task.id });
  }
}

async function workerTurn(
  work: TaskHost,
  task: Item,
  request: AttemptRequest,
): Promise<AttemptOutput> {
  const { s } = work;
  const { backend, signal, runId, attemptId } = request;
  const workspace = task.workspaceId
    ? work.workspaces.require(String(task.workspaceId))
    : undefined;
  const runContext: RunContext = {
    runId,
    role: "worker",
    conversationId: task.conversationId,
    taskId: task.id,
    attemptId,
    projectId: task.projectId ?? null,
    workspace,
    authority: task.authority ?? "own",
    mode: task.mode ?? "ask",
    capability: task.capability,
    shared: false,
    source: "worker",
  };
  const budget = new Budget(
    s,
    runId,
    task.conversationId,
    "background",
    task.id,
  );
  let outcome: WorkerOutcome = {};
  const subagents = new Subagents(work, runContext, {
    depth: task.depth ?? 0,
    task,
    budgetTimer: request.budgetTimer,
    modelCarrier: {
      backend: task.backend,
      model: task.model,
      effort: task.effort,
    },
  });
  const tools = work.buildTools(work, runContext, signal, {
    task,
    budget,
    outcome: (next) => {
      outcome = { ...outcome, ...next };
    },
    subagents,
  });
  const { fields, injectMemories, extra, skills } = resolveContextDecision(
    work,
    task.conversationId,
    {
      ...blackboard(s, task.conversationId, Date.now(), true),
      context: { kind: "worker", taskId: task.id, hasTaskReport: false },
      event: {
        kind: "message",
        source: "worker",
        title: task.title,
        text: task.goal,
        taskId: task.id,
        projectId: task.projectId,
      },
    },
    tools,
  );
  const decision = { fields };
  const context: TurnContext = {
    conversationId: task.conversationId,
    source: "worker",
    ...(await turnWorkspace(work, runContext, signal)),
    ...clock(s),
    title: task.title,
    files: task.files.map((id: string) => {
      const file = s.need(id, "file");
      return { id, title: String(file.title) };
    }),
    checkpoint: checkpointForAgent(task.checkpoint),
    instructions: request.instructions,
    ...(extra.length ? { extra } : {}),
    ...(skills ? { skills } : {}),
    ...(decision.fields.includes("memory") || injectMemories.length
      ? work.memory.hot(task.conversationId, injectMemories)
      : {}),
    previousResult: task.previousResult,
    previousGoal:
      typeof task.previousGoal === "string" && task.previousGoal
        ? task.previousGoal
        : undefined,
  };
  let output = "";
  let input =
    typeof task.pendingInput === "string" && task.pendingInput.trim()
      ? task.pendingInput.trim()
      : String(task.goal);
  let limit: TaskLimit | undefined;
  const runItem = s.need(runId, "run");
  while (true) {
    requestModelTurn(budget, backend);
    const session = workerSession(
      s,
      task,
      runContext,
      backend,
      context,
      tools,
      work.runtime.scope(backend),
    );
    try {
      output = await work.runtime.run({
        session: session.binding,
        runId,
        budget,
        backend,
        selection: {
          model: task.model,
          effort: task.effort,
          permission: task.mode,
        },
        allowWeb: task.capability.web,
        input,
        progress: externalProgress(s, runItem),
        onSteer: (handler) => {
          subagents.listen(handler);
          work.steering.set(runId, handler);
        },
        signal,
        permission: nativePermission(work, runContext, signal),
        context,
        delta: () => {},
        tools,
      });
    } catch (error) {
      if (!(error instanceof TaskLimit)) throw error;
      if (!outcome.submission && !outcome.question) limit = error;
    } finally {
      subagents.listen();
      work.steering.delete(runId);
      session.dispose(
        sessionSurvivesTurn(signal, limit, !!subagents.outstanding.length),
      );
    }
    signal.throwIfAborted();
    if (
      limit ||
      outcome.submission ||
      outcome.question ||
      !subagents.outstanding.length
    )
      break;
    input = await subagents.followUp(signal);
    context.previousGoal = task.goal;
    context.previousResult = output;
  }
  await subagents.close();
  const text = outcome.submission?.summary || output;
  const generated = outcome.submission?.files ?? generatedFiles(s, task, runId);
  return {
    text,
    files: generated,
    submitted:
      !!outcome.submission ||
      (!!subagents.started && !!output && !limit && !outcome.question),
    limit,
    question: outcome.question,
  };
}
