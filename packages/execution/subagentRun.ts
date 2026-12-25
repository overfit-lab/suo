import { blackboard } from "../autonomy/index.ts";
import { resolveContextDecision } from "../context/contextDecision.ts";
import { clock, type TurnContext } from "../context/assembly.ts";
import { checkpointForAgent } from "../context/agentView.ts";
import { Budget } from "../core/budget.ts";
import { err } from "../core/problem.ts";
import { capabilities } from "../runtimes/capabilities.ts";
import { externalProgress } from "../runtimes/progress.ts";
import { subagentSession } from "../runtimes/session.ts";
import { nativePermission } from "../policy/native.ts";
import { registry } from "../tools/index.ts";
import { turnWorkspace } from "../tools/guidance.ts";
import type { RunContext } from "../contracts/run.ts";
import type { Item } from "../contracts/index.ts";
import { beginBudget, TaskLimit } from "../tasks/limits.ts";
import { ensure } from "../storage/index.ts";
import type { Life } from "../core/life.ts";
import { Subagents, type FollowUpEntry } from "./subagents.ts";
import {
  RunLifecycle,
  finalizeOwnerWorkspaces,
  requestModelTurn,
  sessionSurvivesTurn,
} from "./runs.ts";

export async function runSubagent(work: Life, initial: Item) {
  const { s } = work;
  if (work.active.has(initial.id) || initial.status !== "queued") return;
  const current = s.need(initial.id, "run");
  if (current.role !== "subagent") return;
  const parentRun = s.get(String(current.parentRunId ?? ""));
  if (!parentRun || parentRun.status !== "running") {
    s.patch(current.id, {
      status: "cancelled",
      closed: true,
      error: "Parent run ended",
    });
    work.s.emit("run.updated", current.conversationId, current.id);
    finalizeOwnerWorkspaces(work, { type: "run", id: current.id });
    return;
  }
  if (current.closed) return;
  const lifecycle = RunLifecycle.register(work, {
    runId: current.id,
    conversationId: current.conversationId,
  });
  const ctrl = lifecycle.controller;
  const existingFollowUps: FollowUpEntry[] = Array.isArray(current.followUps)
    ? current.followUps
    : [];
  let run = s.patch(current.id, {
    status: "running",
    followUps: existingFollowUps.map((item) => ({ ...item, consumed: true })),
    error: null,
  });
  let output = "";
  let clearBudget: (() => void) | undefined;
  let outcome: { submission?: { summary: string; files?: string[] }; question?: string } = {};
  try {
    clearBudget = beginBudget(s, run, ctrl);
    const workspace = run.workspaceId
      ? work.workspaces.require(String(run.workspaceId))
      : undefined;
    const runContext: RunContext = {
      runId: run.id,
      role: "subagent",
      conversationId: run.conversationId,
      parentRunId: run.parentRunId,
      taskId: run.taskId ?? undefined,
      projectId: run.projectId ?? null,
      workspace,
      authority: run.authority,
      mode: run.mode,
      capability: run.capability,
      shared: !!run.shared,
      source: "delegate",
    };
    const budget = new Budget(
      s,
      run.id,
      run.conversationId,
      "background",
      run.id,
    );
    const children = new Subagents(work, runContext, {
      depth: run.depth ?? 0,
      task: run.taskId ? s.get(String(run.taskId)) : undefined,
      modelCarrier: {
        backend: run.backend,
        model: run.model,
        effort: run.effort,
      },
    });
    const tools = registry(work, runContext, ctrl.signal, {
      budget,
      subagents: children,
      outcome: (next) => {
        outcome = { ...outcome, ...next };
      },
    });
    const { extra, skills } = resolveContextDecision(
      work,
      run.conversationId,
      {
        ...blackboard(s, run.conversationId, Date.now(), true),
        context: { kind: "delegate", hasTaskReport: false },
        event: {
          kind: "message",
          source: "delegate",
          title: run.title,
          text: String(run.goal),
          projectId: run.projectId,
        },
      },
      tools,
    );
    const context: TurnContext = {
      conversationId: run.conversationId,
      source: "delegate",
      ...(await turnWorkspace(work, runContext, ctrl.signal)),
      ...clock(s),
      title: String(run.title || ""),
      ...(extra.length ? { extra } : {}),
      ...(skills ? { skills } : {}),
      checkpoint: checkpointForAgent(run.checkpoint),
      previousGoal:
        typeof run.previousGoal === "string" && run.previousGoal
          ? run.previousGoal
          : undefined,
      previousResult: run.previousResult,
    };
    const backend = String(run.backend);
    ensure(
      capabilities(backend).background,
      "This assistant cannot run subagents right now; choose another assistant.",
    );
    let input =
      typeof run.pendingInput === "string" && run.pendingInput.trim()
        ? run.pendingInput.trim()
        : String(run.goal);
    let limit: TaskLimit | undefined;
    const runItem = s.need(run.id, "run");
    while (true) {
      requestModelTurn(budget, backend);
      const session = subagentSession(
        s,
        run,
        backend,
        context,
        tools,
        work.runtime.scope(backend),
      );
      try {
        output = await work.runtime.run({
          session: session.binding,
          runId: run.id,
          budget,
          backend,
          selection: {
            model: run.model,
            effort: run.effort,
            permission: run.mode,
          },
          allowWeb: run.capability.web,
          input,
          progress: externalProgress(s, runItem),
          onSteer: (handler) => {
            children.listen(handler);
            work.steering.set(run.id, handler);
          },
          signal: ctrl.signal,
          permission: nativePermission(work, runContext, ctrl.signal),
          context,
          delta: () => {},
          tools,
        });
      } catch (error) {
        if (!(error instanceof TaskLimit)) throw error;
        if (!outcome.submission && !outcome.question) limit = error;
      } finally {
        children.listen();
        work.steering.delete(run.id);
        session.dispose(
          sessionSurvivesTurn(
            ctrl.signal,
            limit,
            !!children.outstanding.length,
          ),
        );
      }
      ctrl.signal.throwIfAborted();
      if (
        limit ||
        outcome.submission ||
        outcome.question ||
        !children.outstanding.length
      )
        break;
      input = await children.followUp(ctrl.signal);
      context.previousGoal = String(run.goal);
      context.previousResult = output;
    }
    await children.close();
    const latest = s.need(run.id, "run");
    const unconsumed: FollowUpEntry[] = (
      Array.isArray(latest.followUps) ? latest.followUps : []
    ).filter((item: FollowUpEntry) => !item.consumed);
    if (unconsumed.length && !limit && !ctrl.signal.aborted) {
      const followUpInput = unconsumed
        .map((item) => `Follow-up requirement: ${item.text}`)
        .join("\n\n");
      run = s.patch(run.id, {
        status: "queued",
        previousGoal: String(latest.goal ?? ""),
        pendingInput: followUpInput,
        previousResult: output,
        closed: false,
      });
      return;
    }
    const generated = s
      .all("file", run.conversationId)
      .filter((file) => file.runId === run.id && file.generated)
      .map((file) => file.id);
    const artifacts = [
      ...new Set([...generated, ...(outcome.submission?.files ?? [])]),
    ];
    run = s.patch(run.id, {
      status: outcome.question
        ? "waiting_input"
        : limit
          ? limit.status
          : "completed",
      result: outcome.submission?.summary ?? outcome.question ?? output,
      question: outcome.question ?? null,
      submission: outcome.submission ?? null,
      error: limit ? limit.message : null,
      artifacts,
      deadline: null,
    });
  } catch (error) {
    const problem = ctrl.signal.aborted ? ctrl.signal.reason : error;
    if (problem instanceof TaskLimit) {
      const current = s.get(run.id);
      const artifacts = s
        .all("file", run.conversationId)
        .filter((file) => file.runId === run.id && file.generated)
        .map((file) => file.id);
      if (current && current.status !== "cancelled")
        s.patch(run.id, {
          status: problem.status,
          error: problem.message,
          deadline: null,
          artifacts,
        });
    } else if (
      ctrl.signal.aborted ||
      (error instanceof Error && error.name === "AbortError")
    ) {
      if (s.get(run.id)?.status !== "cancelled")
        s.patch(run.id, { status: "cancelled", error: null, closed: true });
    } else if (s.get(run.id)?.status === "running") {
      s.patch(run.id, { status: "failed", error: err(error) });
    }
  } finally {
    clearBudget?.();
    work.s.emit("run.updated", run.conversationId, run.id);
    lifecycle.cleanup();
    finalizeOwnerWorkspaces(work, { type: "run", id: run.id });
  }
}
