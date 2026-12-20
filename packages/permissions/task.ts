import type { Item } from "../contracts/index.ts";
import { taskWorkspace, verifyWorkspace } from "./projects.ts";
import { ensure, type Store } from "../storage/index.ts";

export function verifyTask(s: Store, task: Item) {
  const chat = s.need(task.chat, "chat");
  ensure(!chat.archived, "请先恢复父聊天", 409);
  if (task.projectId)
    ensure(
      s.get(task.projectId)?.binding === task.binding && task.binding,
      "项目授权已失效",
      403,
    );
  if (task.access.workspace === "none") return;
  const grant = taskWorkspace(s, task);
  ensure(grant, "目录授权已失效，请重新委派任务", 403);
  verifyWorkspace(s, task.chat, grant);
  ensure(
    (chat.agentRevision ?? 0) === task.permissionRevision,
    "助手或权限已更新，请重新委派任务",
    409,
  );
}
