import { invalidateProjectSessions } from "../runtimes/session.ts";
import type { Chats } from "../context/index.ts";
import { basename } from "node:path";
import { ensure, type Store, uid } from "../storage/index.ts";
import type { Item } from "../contracts/index.ts";
import {
  sshNamespace,
  sshLabel,
  workspaceSettings,
} from "../contracts/workspace.ts";
import {
  checkDirectory,
  containsPath,
  directoryPath,
  inspectDirectory,
  overlaps,
  sameDirectory,
  type Directory,
  type Workspace,
} from "./directories.ts";
import {
  defaultWorkspace,
  verifyDefaultWorkspace,
} from "./defaultWorkspace.ts";

export function directoryTarget(store: Store, input: string): Directory {
  const target = inspectDirectory(directoryPath(input));
  checkDirectory(store, target.directory);
  ensure(
    !overlaps(target.directory, defaultWorkspace(store).directory),
    "请选择与默认工作区相互独立的项目目录",
    403,
  );
  return target;
}

export function verifyDirectory(s: Store, target: Directory) {
  const now = directoryTarget(s, target.directory);
  ensure(sameDirectory(now, target), "目录已变化，请重新授权", 409);
  return now.directory;
}

export function projectWorkspace(project?: Item): Workspace | undefined {
  if (!project?.directory || !project.binding || !project.identity) return;
  if (project.workspaceKind === "ssh") {
    const ssh = {
      target: project.target,
      port: project.port ?? 22,
      ...(project.user ? { user: project.user } : {}),
      folder: project.folder || project.directory,
    };
    if (!ssh.target || !ssh.folder) return;
    return {
      directory: project.directory,
      identity: project.identity,
      namespace: project.namespace || sshNamespace(ssh),
      projectId: project.id,
      binding: project.binding,
      ssh,
    };
  }
  return {
    directory: project.directory,
    identity: project.identity,
    projectId: project.id,
    binding: project.binding,
  };
}

export function boundProject(s: Store, chat: string) {
  return projectWorkspace(s.get(s.need(chat, "chat").projectId || ""));
}

export function visibleProjects(s: Store, chat: string) {
  const linked = s.need(chat, "chat").projectId;
  return s
    .all("project")
    .filter((p) => p.id === linked || (chat === "main" && p.binding));
}

// The most specific bound folder owns each path, including nested projects.
export function projectLookup(s: Store, namespace?: string) {
  const projects = s
    .all("project")
    .filter(
      (p) =>
        p.binding &&
        p.directory &&
        (p.namespace || undefined) === (namespace || undefined),
    )
    .sort((a, b) => b.directory.length - a.directory.length);
  return (path: string) =>
    projects.find((p) => containsPath(p.directory, path));
}

export function projectConversation(s: Store, chat: string) {
  const project = s.get(s.need(chat, "chat").projectId || "");
  return project?.binding && project.projectChat === chat ? project : undefined;
}

export function currentWorkspace(store: Store, chat: string) {
  return (
    (chat === "main" ? undefined : boundProject(store, chat)) ??
    defaultWorkspace(store)
  );
}

export function workspaceContext(store: Store, workspace: Workspace) {
  if (workspace.isDefault)
    return {
      title: "默认工作区",
      directory: workspace.directory,
      quotaMB: Number(store.prefs()[workspaceSettings.quota]),
    };
  if (workspace.ssh)
    return {
      title: sshLabel(workspace.ssh),
      directory: workspace.directory,
      projectId: workspace.projectId,
      ssh: true,
    };
  return {
    title: workspace.projectId
      ? store.need(workspace.projectId).title
      : "临时授权目录",
    directory: workspace.directory,
    projectId: workspace.projectId,
  };
}

export function taskWorkspace(store: Store, task: Item): Workspace | undefined {
  if (task.access.workspace === "none" || task.workspaceRequest) return;
  if (task.temporaryWorkspace) return task.temporaryWorkspace;
  const workspace = defaultWorkspace(store);
  if (task.binding === workspace.binding) return workspace;
  const project = projectWorkspace(store.get(task.projectId || ""));
  if (project && task.binding === project.binding) return project;
}

export function verifyWorkspace(s: Store, chat: string, grant: Workspace) {
  if (grant.isDefault) return verifyDefaultWorkspace(s, grant);
  if (grant.ssh) {
    ensure(grant.binding && grant.projectId, "工作区授权已改变", 403);
    const project = projectWorkspace(
      visibleProjects(s, chat).find((p) => p.id === grant.projectId),
    );
    ensure(
      project?.binding === grant.binding &&
        project.projectId === grant.projectId &&
        sameDirectory(project, grant) &&
        project.namespace === grant.namespace,
      "工作区授权已改变",
      403,
    );
    return grant.directory;
  }
  if (grant.binding) {
    const project = projectWorkspace(
      visibleProjects(s, chat).find((p) => p.id === grant.projectId),
    );
    ensure(
      project?.binding === grant.binding &&
        project.projectId === grant.projectId &&
        sameDirectory(project, grant),
      "工作区授权已改变",
      403,
    );
  }
  return verifyDirectory(s, grant);
}

export function foreignProject(s: Store, chat: string, grant: Workspace) {
  if (grant.isDefault) return;
  const project = projectLookup(s, grant.namespace)(grant.directory);
  if (
    project &&
    (project.projectChat !== chat || project.binding !== grant.binding)
  )
    return project;
}

export function assertWritable(s: Store, chat: string, grant: Workspace) {
  ensure(!foreignProject(s, chat, grant), "请将修改交给对应的项目对话", 403);
}

export function createProject(s: Store, chat: string, title: string) {
  ensure(title?.trim(), "请输入项目名称");
  const project = s.put("project", {
    title,
    ownerChat: chat,
    workspaceKind: "local",
  });
  if (!projectConversation(s, chat)) s.patch(chat, { projectId: project.id });
  return project;
}

function ensureConversation(chats: Chats, project: Item, origin: string) {
  const { s } = chats;
  const existing = s.get(project.projectChat || "");
  if (
    existing?.kind === "chat" &&
    existing.projectId === project.id &&
    !existing.archived &&
    existing.id !== "main"
  )
    return existing.id;
  const source = s.get(origin) ?? s.need("main", "chat");
  const target = chats.new({
    title: project.title.slice(0, 120),
    projectId: project.id,
    backend: source.backend || undefined,
  });
  return s.patch(target.id, {
    permission: source.permission,
    model: source.model,
    effort: source.effort,
  }).id;
}

export function ensureProjectConversations(chats: Chats) {
  for (const project of chats.s.all("project")) {
    if (!project.binding) continue;
    chats.s.tx(() => {
      const projectChat = ensureConversation(
        chats,
        project,
        project.ownerChat || "main",
      );
      if (projectChat !== project.projectChat)
        chats.s.patch(project.id, { projectChat });
    });
  }
}

export function bindProject(
  chats: Chats,
  chat: string,
  project: Item,
  target: Directory,
) {
  const s = chats.s;
  return s.tx(() => {
    ensure(
      !s
        .all("project")
        .some(
          (p) =>
            p.id !== project.id &&
            p.binding &&
            p.directory === target.directory &&
            (p.namespace || undefined) === (target.namespace || undefined),
        ),
      "该目录已绑定项目，请打开对应的项目对话",
      409,
    );
    const same = project.binding && sameDirectory(project, target);
    if (!same) invalidateProjectSessions(s, project.id);
    const projectChat = ensureConversation(chats, project, chat);
    return s.patch(project.id, {
      ...target,
      namespace: target.namespace ?? null,
      binding: same ? project.binding : uid("binding"),
      projectChat,
    });
  });
}

export function linkDirectory(
  chats: Chats,
  chat: string,
  target: Directory,
): Workspace {
  const s = chats.s;
  const current = s.get(s.need(chat, "chat").projectId || "");
  const matching = s
    .all("project")
    .find((p) => p.binding && sameDirectory(p, target));
  if (matching) {
    ensure(
      !projectConversation(s, chat) || current?.id === matching.id,
      "请在主对话中关联其他项目",
    );
    s.patch(chat, { projectId: matching.id });
  } else {
    ensure(!projectConversation(s, chat), "请在主对话中绑定其他项目");
    const project =
      current && (!current.directory || current.directory === target.directory)
        ? current
        : createProject(s, chat, basename(target.directory));
    bindProject(chats, chat, project, target);
  }
  return boundProject(s, chat)!;
}
