import type { Item } from "../contracts/index.ts";
import {
  canCancelTask,
  canContinueTask,
  canSendTaskFollowUp,
  isCompletableTaskStatus,
  isLimitTaskStatus,
  isRetryableTaskStatus,
} from "../contracts/tasks.ts";
import { checkContinuation, newTurn } from "../autonomy/limits.ts";
import { invalidateSessions } from "../runtimes/session.ts";
import { ensure, Problem, uid } from "../storage/index.ts";
import { finishTask } from "./outcomes.ts";
import { finalizeOwnerWorkspaces } from "./runs.ts";
import type { FollowUpEntry } from "./subagents.ts";
import { controlTriggeredTask } from "./triggers.ts";
import type { TaskHost } from "./types.ts";

export function controlTask(
  work: TaskHost,
  id: string,
  op: string,
  patch: Record<string, unknown> = {},
): Item {
  const { s, workspaces } = work;
  const old = s.need(id, "task");
  ensure(
    patch.expectedRevision === undefined ||
      patch.expectedRevision === old.revision,
    "Task changed; refresh",
    409,
  );
  ensure(!old.closed, "Task has ended", 409);
  if (old.executor === "conversation")
    return controlTriggeredTask(work, old, op, patch);
  const changes: Record<string, unknown> = {};
  if ((op === "retry" || op === "start") && isLimitTaskStatus(old.status))
    op = "continue";
  if (op === "send") {
    const note = String(patch.note ?? "").trim();
    ensure(
      note && note.length <= 16000,
      "Enter a follow-up requirement of up to 16000 characters",
    );
    if (canContinueTask(old.status, old.budget))
      return controlTask(work, id, "continue", {
        note,
        expectedRevision: old.revision,
      });
    ensure(
      canSendTaskFollowUp(old.status),
      "Select a task that can continue",
      409,
    );
    const existingFollowUps: FollowUpEntry[] = Array.isArray(old.followUps)
      ? old.followUps
      : [];
    const entry: FollowUpEntry = {
      id: uid("followup"),
      text: note,
      created: Date.now(),
      consumed: false,
    };
    const next = s.patch(id, {
      goal: `${old.goal}\n\nFollow-up requirement: ${note}`,
      followUps: [...existingFollowUps, entry],
    });
    if (old.status === "running" && old.runId) {
      work.steering.get(String(old.runId))?.(note, () => {
        const current = s.need(id, "task");
        if (current.status === "running" && current.runId === old.runId) {
          const list: FollowUpEntry[] = Array.isArray(current.followUps)
            ? current.followUps
            : [];
          s.patch(id, {
            followUps: list.map((item) =>
              item.id === entry.id ? { ...item, consumed: true } : item,
            ),
            submission: null,
            question: null,
          });
        }
      });
    }
    return next;
  }
  if (
    ["start", "resume", "retry", "continue"].includes(op) &&
    old.workspaceId
  ) {
    const workspace = workspaces.require(String(old.workspaceId));
    ensure(
      workspace.binding === old.binding ||
        (!old.projectId && workspace.kind === "temp"),
      "Workspace authorization expired; assign the task again",
      403,
    );
    workspaces.verify(workspace);
  }
  if (op === "continue") {
    ensure(
      canContinueTask(old.status, old.budget),
      "Select a task that can continue",
    );
    checkContinuation(s, old);
    const note =
      String(patch.note ?? "").trim() ||
      "Continue from the existing progress and report the result.";
    ensure(
      note.length <= 16000,
      "Follow-up requirement must be at most 16000 characters",
    );
    changes.status = "queued";
    changes.error = "";
    changes.closed = false;
    changes.previousGoal = old.goal;
    changes.pendingInput = note;
    changes.goal = `${old.goal}\n\n${note}`;
    changes.followUps = (
      Array.isArray(old.followUps) ? (old.followUps as FollowUpEntry[]) : []
    ).map((item) => ({ ...item, consumed: true }));
    changes.previousResult = old.question || old.result || old.previousResult;
    changes.previousArtifacts = old.artifacts;
    changes.files = [...new Set([...old.files, ...(old.artifacts ?? [])])];
  } else if (op === "cancel") {
    ensure(canCancelTask(old.status), "Cannot cancel in the current state");
    if (old.runId) {
      work.active.get(String(old.runId))?.abort();
      for (const run of s.all("run", old.conversationId))
        if (
          run.parentRunId === old.runId &&
          ["queued", "running"].includes(run.status)
        )
          work.active.get(run.id)?.abort();
    }
    invalidateSessions(s, old.conversationId, id);
    if (old.status === "completed") {
      changes.closed = true;
      const updated = s.patch(
        id,
        changes,
        patch.expectedRevision as number | undefined,
      );
      finalizeOwnerWorkspaces(work, { type: "task", id });
      return updated;
    }
    changes.status = "cancelled";
    changes.closed = true;
    const updated = finishTask(s, id, "cancelled", changes);
    finalizeOwnerWorkspaces(work, { type: "task", id });
    return updated;
  } else if (op === "complete") {
    ensure(isCompletableTaskStatus(old.status), "Review the task first");
    changes.status = "completed";
    changes.result = "Confirmed complete by the user";
  } else if (op === "resume") {
    ensure(
      old.status === "needs_review" && patch.confirmed === true,
      "Review the executed operations first",
    );
    changes.status = "queued";
    changes.error = "";
  } else if (op === "retry" || op === "start") {
    ensure(
      isRetryableTaskStatus(old.status),
      "Cannot dispatch in the current state",
    );
    changes.status = "queued";
    changes.error = "";
    changes.closed = false;
    if (typeof patch.backend === "string") changes.backend = patch.backend;
    if (Array.isArray(patch.files)) {
      ensure(patch.files.length <= 12, "Invalid attachment count");
      for (const fileId of patch.files)
        ensure(
          s.need(String(fileId), "file").conversationId === old.conversationId,
          "Attachment does not belong to this task",
        );
      changes.files = patch.files;
    }
    if (typeof patch.note === "string" && patch.note.trim())
      changes.goal = [old.goal, old.question, patch.note]
        .filter(Boolean)
        .join("\n");
  } else if (op === "progress") {
    ensure(old.status === "running", "Task has ended");
    changes.progress = patch.progress;
    changes.checkpoint = {
      completed: patch.progress,
      next: patch.next,
      runId: old.runId,
      at: Date.now(),
    };
  } else throw new Problem("Invalid task operation");
  if (op === "complete") {
    const updated = finishTask(s, id, String(changes.status), changes);
    finalizeOwnerWorkspaces(work, { type: "task", id });
    return updated;
  }
  if (changes.status === "queued") Object.assign(changes, newTurn(old));
  return s.patch(id, changes, patch.expectedRevision as number | undefined);
}
