import type { Item } from "../contracts/index.ts";
import { taskWorkspace, verifyWorkspace } from "./projects.ts";
import { ensure, type Store } from "../storage/index.ts";

export function verifyTask(s: Store, task: Item) {
  const chat = s.need(task.chat, "chat");
  ensure(!chat.archived, "Restore the parent chat first", 409);
  if (task.projectId)
    ensure(
      s.get(task.projectId)?.binding === task.binding && task.binding,
      "Project authorization expired",
      403,
    );
  if (task.access.workspace === "none") return;
  const grant = taskWorkspace(s, task);
  ensure(grant, "Directory authorization expired; delegate the task again", 403);
  verifyWorkspace(s, task.chat, grant);
  ensure(
    (chat.agentRevision ?? 0) === task.permissionRevision,
    "Assistant or permissions updated; delegate the task again",
    409,
  );
}
