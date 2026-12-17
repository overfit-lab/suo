import { realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join, parse, relative, sep } from "node:path";
import { ensure, Problem, uid, type Store } from "../storage/index.ts";
import { workspaceDirectory, type Item } from "../contracts/index.ts";

const invalidPathCharacters = /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/;
export const sensitive =
  /^(?:\.|id_(?:rsa|ed25519|ecdsa)(?:\.|$)|credentials(?:\.|$)|secrets?(?:\.|$))|\.(?:key|pem|pfx|p12|kdbx|env)$/i;
export type Directory = { directory: string; identity: string };
export type Workspace = Directory & { binding?: string; projectId?: string };

export function sameDirectory(current: Directory | Item, target: Directory) {
  return (
    current.directory === target.directory &&
    current.identity === target.identity
  );
}

export function containsPath(parent: string, path: string) {
  const child = relative(parent, path);
  return !isAbsolute(child) && child !== ".." && !child.startsWith(".." + sep);
}

export function directoryTarget(s: Store, input: string): Directory {
  const parsed = workspaceDirectory.safeParse(input);
  ensure(
    parsed.success && !invalidPathCharacters.test(parsed.data),
    "请填写有效的目录路径",
  );
  const raw = parsed.data;
  const path = raw.startsWith("~/") ? join(homedir(), raw.slice(2)) : raw;
  ensure(isAbsolute(path), "请填写绝对路径或以 ~/ 开头的目录");
  try {
    const directory = realpathSync(path);
    const home = realpathSync(s.home);
    const stat = statSync(directory, { bigint: true });
    ensure(stat.isDirectory(), "请选择一个目录");
    ensure(
      directory !== parse(directory).root &&
        !containsPath(directory, home) &&
        !containsPath(home, directory) &&
        !containsPath(directory, realpathSync(homedir())) &&
        !directory.split(sep).some((part) => sensitive.test(part)) &&
        !invalidPathCharacters.test(directory),
      "该目录受保护，请选择具体的项目目录",
      403,
    );
    return { directory, identity: `${stat.dev}:${stat.ino}` };
  } catch (error) {
    if (error instanceof Problem) throw error;
    throw new Problem("请检查目录是否存在且可访问");
  }
}

export function verifyDirectory(s: Store, target: Directory) {
  const now = directoryTarget(s, target.directory);
  ensure(sameDirectory(now, target), "目录已变化，请重新授权", 409);
  return now.directory;
}

export function boundProject(s: Store, chat: string): Workspace | undefined {
  const project = s.get(s.need(chat, "chat").projectId || "");
  if (!project?.directory || !project.binding || !project.identity) return;
  return {
    directory: project.directory,
    identity: project.identity,
    projectId: project.id,
    binding: project.binding,
  };
}

export function verifyWorkspace(s: Store, chat: string, grant: Workspace) {
  if (grant.binding) {
    const project = boundProject(s, chat);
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

export function createProject(s: Store, chat: string, title: string) {
  ensure(title?.trim(), "请输入项目名称");
  const project = s.put("project", { title, ownerChat: chat });
  s.patch(chat, { projectId: project.id });
  return project;
}

export function bindProject(
  s: Store,
  chat: string,
  project: Item,
  target: Directory,
  watch: boolean,
) {
  const same = project.binding && sameDirectory(project, target);
  ensure(
    !project.watch || (same && chat === project.ownerChat),
    "请先关闭原有监听",
  );
  return s.tx(() => {
    let place = project.place;
    if (watch && !place)
      place = s.put("chat", {
        title: project.title + " · 工作区",
        named: true,
        type: "place",
        projectId: project.id,
        focusRevision: 0,
        backend: "",
      }).id;
    if (place)
      s.add(place, "system", watch ? "已开始监听 CSV 文件" : "已暂停监听");
    return s.patch(project.id, {
      ...target,
      binding: same ? project.binding : uid("binding"),
      watch,
      ownerChat: chat,
      place,
    });
  });
}

// Linking an existing project preserves its owner, watchers and prior grants.
export function linkDirectory(
  s: Store,
  chat: string,
  target: Directory,
): Workspace {
  const current = s.get(s.need(chat, "chat").projectId || "");
  const matching = s
    .all("project")
    .find((p) => p.binding && sameDirectory(p, target));
  if (matching) {
    s.patch(chat, { projectId: matching.id });
  } else {
    const project =
      current && (!current.directory || current.directory === target.directory)
        ? current
        : createProject(s, chat, basename(target.directory));
    bindProject(s, chat, project, target, false);
  }
  return boundProject(s, chat)!;
}
