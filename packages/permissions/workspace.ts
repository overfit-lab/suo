import type { Item, WorkspaceAccess } from "../contracts/index.ts";
import type { Life } from "../core/life.ts";
import { ensure, type Store } from "../storage/index.ts";
import {
  boundProject,
  directoryTarget,
  linkDirectory,
  projectWorkspace,
  visibleProjects,
  currentWorkspace,
  verifyDirectory,
  verifyWorkspace,
} from "./projects.ts";
import {
  directoryPath,
  sameDirectory,
  type Directory,
  type Workspace,
} from "./directories.ts";
import { defaultWorkspace } from "./defaultWorkspace.ts";

export type WorkspaceRequest = {
  reason: string;
  access: WorkspaceAccess;
  task: boolean;
  path?: string;
  target?: Directory;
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
  path?: string | null,
  projectId?: string,
): WorkspacePlan {
  const current = s.need(chat, "chat");
  const project = boundProject(s, chat);
  const workspace = defaultWorkspace(s);
  const accept = (grant: Workspace) => {
    verifyWorkspace(s, chat, grant);
    return { grant };
  };
  if (projectId !== undefined) {
    ensure(path === undefined, "请单独指定项目或目录");
    const grant = projectWorkspace(
      visibleProjects(s, chat).find((p) => p.id === projectId),
    );
    ensure(grant, "请选择已连接的项目", 403);
    return accept(grant);
  }
  if (path === undefined)
    return accept(task && project ? project : currentWorkspace(s, chat));
  if (path && directoryPath(path) === workspace.directory)
    return accept(workspace);
  const target = path ? directoryTarget(s, path) : undefined;
  const registered =
    target &&
    visibleProjects(s, chat).find((p) => p.binding && sameDirectory(p, target));
  if (registered) return accept(projectWorkspace(registered)!);
  return {
    request: {
      access,
      reason,
      task,
      path: path ?? undefined,
      target,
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
      current.projectId === request.projectId &&
      boundProject(s, chat)?.binding === request.binding &&
      current.agentRevision === request.agentRevision,
    "聊天或项目授权已改变，请重新申请",
    409,
  );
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
  return choice.bind ? linkDirectory(work.chats, chat, target) : target;
}
