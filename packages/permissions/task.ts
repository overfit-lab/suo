import type { Item, WorkspaceAccess } from "../contracts/index.ts";
import { isReadOnly } from "../contracts/permissions.ts";
import type { Workspace } from "./directories.ts";
import { foreignProject, taskWorkspace, verifyWorkspace } from "./projects.ts";
import { ensure, type Store } from "../storage/index.ts";

export function taskDestination(
  s: Store,
  chat: string,
  access: WorkspaceAccess | "none",
  workspace?: Workspace,
) {
  if (!workspace) return;
  verifyWorkspace(s, chat, workspace);
  if (access === "read") return;
  const project = foreignProject(s, chat, workspace);
  if (!project) return;
  ensure(workspace.projectId, "请从项目列表选择对应项目，再交办修改", 403);
  const target = s.need(project.projectChat, "chat");
  ensure(
    !target.archived && target.projectId === project.id,
    "请先打开对应的项目对话",
    409,
  );
  return {
    relation: "project",
    targetChat: target.id,
    targetRevision: target.agentRevision ?? 0,
    backend: target.backend || s.prefs()["agent.default"],
  };
}

export function verifyTask(s: Store, task: Item) {
  if (task.access.workspace === "none") return;
  const grant = taskWorkspace(s, task);
  ensure(grant, "目录授权已失效，请重新交办任务", 403);
  const route = taskDestination(s, task.chat, task.access.workspace, grant);
  ensure(
    route?.targetChat ===
      (task.relation === "project" ? task.targetChat : undefined),
    "项目对话已变化，请重新交办任务",
    409,
  );
  if (route) {
    const source = s.need(task.chat, "chat");
    const target = s.need(route.targetChat, "chat");
    ensure(
      !source.archived &&
        !isReadOnly(source.permission) &&
        !isReadOnly(target.permission),
      "当前聊天仅支持查阅，请先确认权限模式",
      403,
    );
    ensure(
      (source.agentRevision ?? 0) === task.permissionRevision &&
        route.backend === task.backend &&
        route.targetRevision === task.targetRevision,
      "助手或权限已更新，请重新交办任务",
      409,
    );
  }
}
