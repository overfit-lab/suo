import type { Item, WorkspaceAccess } from "../contracts/index.ts";
import type { Life } from "../core/life.ts";
import { ensure, type Store } from "../storage/index.ts";
import {
  boundProject,
  directoryTarget,
  linkDirectory,
  sameDirectory,
  verifyDirectory,
  verifyWorkspace,
  type Directory,
  type Workspace,
} from "./projects.ts";

export type WorkspaceRequest = {
  reason: string;
  access: WorkspaceAccess;
  task: boolean;
  path?: string;
  target?: Directory;
  canBind: boolean;
  projectId?: string;
  binding?: string;
  agentRevision?: number;
};
export type WorkspacePlan =
  { grant: Workspace } | { request: WorkspaceRequest };
export type WorkspaceChoice = { bind?: boolean; directory?: string };

export function planWorkspace(
  s: Store,
  chat: string,
  access: WorkspaceAccess,
  reason: string,
  task: boolean,
  path?: string,
): WorkspacePlan {
  const current = s.need(chat, "chat");
  const project = boundProject(s, chat);
  const target = path ? directoryTarget(s, path) : undefined;
  if (project && (!target || sameDirectory(project, target))) {
    verifyWorkspace(s, chat, project);
    return { grant: project };
  }
  return {
    request: {
      access,
      reason,
      task,
      path,
      target,
      canBind: current.type !== "place",
      projectId: current.projectId,
      binding: project?.binding,
      agentRevision: current.agentRevision,
    },
  };
}

export function checkWorkspaceRules(
  work: Life,
  chat: string,
  action: Record<string, unknown>,
) {
  work.tree.evaluate("before_action", "workspace_request", chat, {
    action: { ...action, name: "workspace_request" },
  });
}

// Only the owner decision endpoint may turn the preview into a durable binding.
export function approveWorkspace(
  work: Life,
  approval: Item,
  choice: WorkspaceChoice,
): Workspace {
  const { s } = work;
  const { chat, details } = approval;
  const request: WorkspaceRequest = details.workspace;
  const current = s.need(chat, "chat");
  ensure(
    work.waiting.has(approval.id) &&
      !current.archived &&
      !current.detached &&
      current.projectId === request.projectId &&
      boundProject(s, chat)?.binding === request.binding &&
      current.agentRevision === request.agentRevision,
    "聊天或项目授权已改变，请重新申请",
    409,
  );
  ensure(!choice.bind || request.canBind, "请在普通聊天中绑定项目", 403);
  ensure(
    !request.target || choice.directory === undefined,
    "请核对原申请中的目录",
    409,
  );
  const target = request.target || directoryTarget(s, choice.directory || "");
  verifyDirectory(s, target);
  if (request.path)
    ensure(
      sameDirectory(directoryTarget(s, request.path), target),
      "目录已变化，请重新申请",
      409,
    );
  const action = {
    ...details,
    directory: target.directory,
    bind: !!choice.bind,
  };
  work.tree.evaluate("before_action", details.name, chat, { action });
  if (request.task) checkWorkspaceRules(work, chat, action);
  return choice.bind ? linkDirectory(s, chat, target) : target;
}
