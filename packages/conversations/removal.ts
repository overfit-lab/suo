import { rmSync } from "node:fs";
import { mainConversationId } from "../contracts/conversation.ts";
import { finalizeOwnerWorkspaces } from "../workspaces/ownership.ts";
import { invalidateSessions } from "../runtimes/session.ts";
import { ensure } from "../storage/index.ts";
import type { Conversations } from "./index.ts";

function hasUnfinishedWork(chats: Conversations, id: string) {
  const { s } = chats;
  const activeMessage = s.db
    .prepare(
      "SELECT 1 FROM messages WHERE conversation=? AND status IN ('queued','running','steering') LIMIT 1",
    )
    .get(id);
  if (activeMessage) return true;
  const activeItem = s.db
    .prepare(
      `SELECT 1 FROM items WHERE conversation=? AND (
        (kind='task' AND json_extract(payload,'$.status') NOT IN ('completed','failed','cancelled','needs_review','budget_exhausted','cost_exhausted','wall_time_exhausted'))
        OR (kind='run' AND json_extract(payload,'$.status') IN ('queued','running'))
        OR (kind='compaction' AND json_extract(payload,'$.status') IN ('queued','running'))
        OR (kind='approval' AND json_extract(payload,'$.status')='pending')
        OR (kind='operation' AND json_extract(payload,'$.status')='running')
      ) LIMIT 1`,
    )
    .get(id);
  return !!activeItem;
}

/**
 * Rows owned by the conversation (messages and every item kind) are removed
 * through the `conversation` column. Resources outside the database
 * (workspaces, memory, attachment files) are released explicitly afterwards.
 */
export function removeConversation(this: Conversations, id: string, rev?: number) {
  const { s } = this;
  const conversation = s.need(id, "conversation");
  ensure(id !== mainConversationId, "This conversation cannot be deleted", 409);
  ensure(!rev || rev === conversation.revision, "Item changed", 409);
  ensure(
    !hasUnfinishedWork(this, id),
    "There are unfinished tasks, approvals, operations or messages",
    409,
  );
  const files = s.all("file", id);
  const taskIds = s.all("task", id).map((task) => task.id);
  const runIds = s.all("run", id).map((run) => run.id);
  s.tx(() => {
    for (const row of s.all("conversation")) {
      if (row.parentId !== id) continue;
      invalidateSessions(s, row.id);
      s.patch(row.id, { parentId: null, forkPoint: null });
    }
    if (conversation.workspaceId && conversation.workspaceMode === "isolated")
      this.workspaces.release(conversation.workspaceId);
    invalidateSessions(s, id);
    s.db.prepare("DELETE FROM messages WHERE conversation=?").run(id);
    s.db.prepare("DELETE FROM items WHERE conversation=?").run(id);
    s.emit("conversation.deleted", id, id);
  });
  this.memory.removeConversation(id);
  for (const taskId of taskIds)
    finalizeOwnerWorkspaces(this, { type: "task", id: taskId });
  for (const runId of runIds)
    finalizeOwnerWorkspaces(this, { type: "run", id: runId });
  for (const file of files) rmSync(this.path(file.id), { force: true });
}
