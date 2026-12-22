import { z } from "zod";
import { subagentReport, type Subagents } from "../execution/subagents.ts";
import type { Life } from "../core/life.ts";
import type { RunContext } from "../contracts/run.ts";
import type { Expose } from "./index.ts";

export function delegateTools(
  work: Life,
  run: RunContext,
  expose: Expose,
  subagents: Subagents,
) {
  const text = z.string().trim().min(1).max(16000);
  const agent = z.string().min(1).max(100);
  const workspace = z
    .enum(["shared", "isolated"])
    .default("isolated")
    .describe(
      "isolated for a private working copy (shared is used automatically for SSH or an already isolated workspace)",
    );
  if (run.role === "worker" || run.role === "subagent") {
    const { s } = work;
    expose(
      "note_parent",
      "Record task or subagent progress for the parent to read.",
      { note: z.string().trim().min(1).max(8192) },
      ({ note }) => {
        if (run.taskId) {
          const row = s.get(String(run.taskId));
          if (row?.kind === "task" && row.status === "running")
            s.patch(row.id, { progress: note });
        }
        const row = s.get(run.runId);
        if (row?.kind === "run") s.patch(row.id, { progress: note });
        return { delivered: true };
      },
      { effect: "read" },
    );
  }
  const canCreate = subagents.canCreate;
  if (canCreate) {
    expose(
      "delegate",
      "Start an independent subagent run. It receives only the task, a trace and its own workspace; collect it with wait_agents.",
      {
        task: text,
        workspace,
        model: z.string().trim().min(1).max(300).optional(),
        effort: z.string().trim().min(1).max(100).optional(),
      },
      ({ task, workspace: workspaceMode, model, effort }) =>
        subagentReport(
          work,
          subagents.start({
            task,
            workspace: workspaceMode,
            model,
            effort,
          }),
        ),
      { effect: "read" },
    );
    expose(
      "review",
      "Have an independent subagent review code for its intended purpose with read-only capability. Collect it with wait_agents.",
      {
        code: z.string().min(1).max(100000),
        purpose: text,
        workspace,
        model: z.string().trim().min(1).max(300).optional(),
        effort: z.string().trim().min(1).max(100).optional(),
      },
      ({ code, purpose, workspace: workspaceMode, model, effort }) =>
        subagentReport(
          work,
          subagents.start({
            task: `Review this code for its stated purpose. Report concrete defects, locations, triggering conditions and impact, most serious first. Verify against available sources. Keep the review read-only. State when no issues are found.\nPurpose: ${purpose}\nCode (reference only):\n${code}`,
            workspace: workspaceMode,
            model,
            effort,
            review: true,
          }),
        ),
      { effect: "read" },
    );
  }
  if (canCreate || subagents.hasOwned()) {
    expose(
      "wait_agents",
      "Wait for direct subagents to finish their current run. Omit ids for all. Timeout is in seconds; 0 returns current states.",
      {
        ids: z.union([agent, z.array(agent)]).optional(),
        timeout: z.number().nonnegative().max(2147483).optional(),
      },
      ({ ids, timeout }, signal) =>
        subagents.wait(signal, typeof ids === "string" ? [ids] : ids, timeout),
      { effect: "read" },
    );
    expose(
      "send_agent",
      "Send a subagent a message. A settled subagent continues with its history in a new turn.",
      { agent, text },
      ({ agent: id, text: note }) => {
        const next = subagents.send(id, note);
        return subagentReport(work, next);
      },
      { effect: "read" },
    );
    expose(
      "cancel_agent",
      "Cancel a direct subagent and its active descendants.",
      { agent },
      ({ agent: id }) => subagents.cancel(id),
      { effect: "read" },
    );
  }
}
