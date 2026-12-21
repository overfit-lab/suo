import type { Item, WorkspaceAccess } from "../contracts/index.ts";
import type { Life } from "../core/life.ts";
import { ensure, type Store } from "../storage/index.ts";
import {
  chatWorkspace,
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

type WorkspaceRequest = {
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
export type WorkspaceChoice = {
  persist?: boolean;
  bind?: boolean;
  directory?: string;
};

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
  const workspace = chatWorkspace(s, chat);
  const accept = (grant: Workspace) => {
    verifyWorkspace(s, chat, grant);
    return { grant };
  };
  if (projectId !== undefined) {
    ensure(path === undefined, "Specify either a project or a directory");
    if (workspace && projectId === workspace.projectId)
      return accept(workspace);
    const grant = projectWorkspace(
      visibleProjects(s, chat).find((p) => p.id === projectId),
    );
    ensure(grant, "Select a connected project", 403);
    return accept(grant);
  }
  if (path === undefined) return accept(currentWorkspace(s, chat));
  if (path && workspace && directoryPath(path) === workspace.directory)
    return accept(workspace);
  if (
    current.copy ||
    (current.delegatedTask && s.get(current.delegatedTask)?.copy)
  )
    ensure(
      !path || path === workspace?.directory,
      "Use another directory in a new chat",
      403,
    );
  const target = path ? directoryTarget(s, path) : undefined;
  const registered =
    target &&
    visibleProjects(s, chat).find(
      (p) =>
        p.projectKind === "folder" && p.binding && sameDirectory(p, target),
    );
  if (registered) return accept(projectWorkspace(registered)!);
  return {
    request: {
      access,
      reason,
      task,
      path: path ?? undefined,
      target,
      projectId: current.projectId,
      binding: workspace?.binding,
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
      chatWorkspace(s, chat)?.binding === request.binding &&
      current.agentRevision === request.agentRevision,
    "Chat or project authorization changed; request again",
    409,
  );
  ensure(
    !request.target || choice.directory === undefined,
    "Use the directory from the original request",
    409,
  );
  const target = request.target || directoryTarget(s, choice.directory || "");
  verifyDirectory(s, target);
  if (request.path)
    ensure(
      sameDirectory(directoryTarget(s, request.path), target),
      "Directory changed; request again",
      409,
    );
  const action = {
    ...details,
    directory: target.directory,
    bind: !!choice.bind,
  };
  work.tree.evaluate("before_action", details.name, chat, { action });
  if (request.task) checkWorkspaceRules(work, chat, action);
  return choice.bind ? linkDirectory(s, target) : target;
}
