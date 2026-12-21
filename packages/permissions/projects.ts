import { executionChat } from "../context/projectScope.ts";
import { invalidateProjectSessions } from "../runtimes/session.ts";
import { basename } from "node:path";
import { ensure, type Store, uid } from "../storage/index.ts";
import type { Item } from "../contracts/index.ts";
import { sshNamespace, sshLabel } from "../contracts/workspace.ts";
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
import { defaultProject } from "./defaultProject.ts";
import {
  defaultProjectId,
  projectDefaults,
  type ProjectKind,
} from "../contracts/project.ts";

export function directoryTarget(store: Store, input: string): Directory {
  const target = inspectDirectory(directoryPath(input));
  checkDirectory(store, target.directory);
  ensure(
    !overlaps(target.directory, defaultProject(store).directory),
    "Choose a project directory independent of the default project",
    403,
  );
  return target;
}

export function verifyDirectory(s: Store, target: Directory) {
  const now = directoryTarget(s, target.directory);
  ensure(sameDirectory(now, target), "Directory changed; authorize again", 409);
  return now.directory;
}

export function projectWorkspace(project?: Item): Workspace | undefined {
  if (
    project?.kind !== "project" ||
    !project.directory ||
    !project.binding ||
    !project.identity
  )
    return;
  if (project.projectKind === "ssh") {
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

export function chatWorkspace(s: Store, chat: string) {
  const row = executionChat(s, chat);
  if (row.copy) return copyMount(row);
  const task = row.delegatedTask && s.get(row.delegatedTask);
  if (task?.copy || task?.inheritedCopy) return taskWorkspace(s, task);
  return projectWorkspace(s.get(row.projectId));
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

export function currentWorkspace(store: Store, chat: string) {
  const grant = chatWorkspace(store, chat);
  ensure(grant, "Connect a project directory first", 403);
  return grant;
}

export function workspaceContext(store: Store, workspace: Workspace) {
  const project = workspace.projectId
    ? store.need(workspace.projectId, "project")
    : undefined;
  return {
    title: workspace.ssh
      ? sshLabel(workspace.ssh)
      : (project?.title ?? "Temporary directory"),
    directory: workspace.directory,
    projectId: workspace.projectId,
    ...(workspace.ssh ? { ssh: true } : {}),
    ...(project?.quotaMB && !workspace.copy
      ? { quotaMB: project.quotaMB }
      : {}),
  };
}

function copyMount(owner: Item): Workspace {
  const { directory, identity, source } = owner.copy;
  return {
    directory,
    identity,
    binding: source.binding,
    projectId: source.projectId,
    copy: owner.copy,
    isolated: true,
  };
}
export function taskWorkspace(store: Store, task: Item): Workspace | undefined {
  if (task.access.workspace === "none" || task.workspaceRequest) return;
  if (task.copy) return copyMount(task);
  if (task.inheritedCopy) return task.inheritedCopy;
  if (task.temporaryWorkspace) return task.temporaryWorkspace;
  const project = projectWorkspace(store.get(task.projectId || ""));
  if (project && task.binding === project.binding) return project;
}

export function verifyWorkspace(s: Store, chat: string, grant: Workspace) {
  if (grant.copy) {
    verifyWorkspace(s, chat, grant.copy.source);
    const owner = s.need(grant.copy.ownerId);
    ensure(
      owner.copy &&
        sameDirectory(owner.copy, grant) &&
        sameDirectory(inspectDirectory(grant.directory), grant),
      "Isolated copy changed",
      409,
    );
    return grant.directory;
  }
  if (grant.binding || grant.ssh || grant.projectId) {
    const current = projectWorkspace(s.get(grant.projectId ?? ""));
    ensure(
      current &&
        current.binding === grant.binding &&
        sameDirectory(current, grant) &&
        current.namespace === grant.namespace,
      "Workspace authorization changed; confirm the project directory again",
      403,
    );
    if (grant.ssh) return grant.directory;
    if (grant.projectId === defaultProjectId) {
      ensure(
        sameDirectory(inspectDirectory(grant.directory), grant),
        "Default project directory changed; confirm again",
        409,
      );
      return grant.directory;
    }
  }
  return verifyDirectory(s, grant);
}

export function assertWritable(s: Store, chat: string, grant: Workspace) {
  verifyWorkspace(s, chat, grant);
  const owner = projectLookup(s, grant.namespace)(grant.directory);
  ensure(!owner || owner.binding === grant.binding, "Operate in the corresponding project", 403);
}
export function createProject(
  s: Store,
  title: string,
  projectKind: ProjectKind,
) {
  ensure(title?.trim(), "Enter a project name");
  return s.put("project", {
    title: title.trim(),
    ...projectDefaults(projectKind),
  });
}

export function clearProjectAccess(s: Store, id: string) {
  invalidateProjectSessions(s, id);
  for (const norm of s.all("norm")) if (norm.projectId === id) s.del(norm.id);
  return { check: "", programs: [] };
}

export function unbindProject(s: Store, id: string) {
  ensure(id !== defaultProjectId, "Change the directory in default project settings");
  return s.tx(() =>
    s.patch(id, {
      ...clearProjectAccess(s, id),
      directory: null,
      identity: null,
      binding: null,
      namespace: null,
      proactive: "off",
    }),
  );
}

export function bindProject(s: Store, project: Item, target: Directory) {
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
      "This directory is already connected; choose an existing project",
      409,
    );
    ensure(
      s.need(project.id, "project").revision === project.revision,
      "Project updated; confirm again",
      409,
    );
    const same = project.binding && sameDirectory(project, target);
    ensure(!project.binding || same, "Remove the current authorization first", 409);
    if (!same) invalidateProjectSessions(s, project.id);
    return s.patch(project.id, {
      ...target,
      namespace: target.namespace ?? null,
      binding: same ? project.binding : uid("binding"),
    });
  });
}

export function linkDirectory(s: Store, target: Directory): Workspace {
  return s.tx(() => {
    const existing = s
      .all("project")
      .find(
        (p) =>
          p.projectKind === "folder" &&
          p.binding &&
          p.directory === target.directory,
      );
    if (existing && sameDirectory(existing, target))
      return projectWorkspace(existing)!;
    const project = existing
      ? unbindProject(s, existing.id)
      : createProject(s, basename(target.directory), "folder");
    return projectWorkspace(bindProject(s, project, target))!;
  });
}
