import {
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { execFileSync } from "node:child_process";
import { basename, dirname, join, relative, resolve } from "node:path";
import type { Item } from "../contracts/index.ts";
import { ignoredFolders, type SshTarget } from "../contracts/workspace.ts";
import { credentialPath } from "../shared/paths.ts";
import { ensure, uid, type Store } from "../storage/index.ts";
import {
  canonical,
  containsPath,
  inspectDirectory,
  sameDirectory,
} from "./paths.ts";
import type {
  Directory,
  WorkspaceKind,
  WorkspaceOwner,
  WorkspaceRef,
} from "../contracts/workspace.ts";

const activeStatus = "active";

function git(root: string, ...args: string[]) {
  return execFileSync(
    "git",
    [
      "-c",
      "core.hooksPath=/dev/null",
      "-c",
      "core.fsmonitor=false",
      "-C",
      root,
      ...args,
    ],
    { timeout: 30000, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  ).trim();
}

export function workspaceRef(row: Item): WorkspaceRef {
  const ownerType = String(row.ownerType ?? "project") as WorkspaceOwner["type"];
  const ownerId = String(row.ownerId ?? row.projectId ?? "");
  return {
    id: row.id,
    kind: row.workspaceKind as WorkspaceKind,
    projectId: row.projectId ?? null,
    root: String(row.root),
    identity: String(row.identity),
    binding: String(row.binding),
    ...(row.namespace ? { namespace: String(row.namespace) } : {}),
    ...(row.ssh ? { ssh: row.ssh as SshTarget } : {}),
    isolated:
      row.workspaceKind === "worktree" ||
      row.workspaceKind === "copy" ||
      row.workspaceKind === "temp",
    owner: { type: ownerType, id: ownerId },
    ...(row.git ? { git: row.git } : {}),
    ...(row.branch ? { branch: String(row.branch) } : {}),
  };
}

export class Workspaces {
  private s: Store;

  constructor(store: Store) {
    this.s = store;
  }

  get(id: string): WorkspaceRef | undefined {
    const row = this.s.get(id);
    if (!row || row.kind !== "workspace" || row.status !== activeStatus) return;
    return workspaceRef(row);
  }

  require(id: string): WorkspaceRef {
    const workspace = this.get(id);
    ensure(workspace, "Workspace authorization expired; open the project again", 403);
    return workspace;
  }

  forProject(projectId: string): WorkspaceRef | undefined {
    const row = this.s
      .all("workspace")
      .find(
        (item) =>
          item.workspaceKind === "shared" &&
          item.ownerType === "project" &&
          item.ownerId === projectId &&
          item.status === activeStatus,
      );
    return row ? workspaceRef(row) : undefined;
  }

  ensureShared(project: Item): WorkspaceRef {
    ensure(project.directory && project.binding, "Connect the project directory first", 403);
    const existing = this.forProject(project.id);
    if (
      existing &&
      existing.binding === project.binding &&
      existing.root === project.directory &&
      existing.identity === project.identity &&
      (existing.namespace ?? undefined) === (project.namespace ?? undefined)
    )
      return existing;
    if (existing) this.release(existing.id);
    const ssh: SshTarget | undefined =
      project.projectKind === "ssh"
        ? {
            target: project.target,
            port: project.port ?? 22,
            ...(project.user ? { user: project.user } : {}),
            folder: project.folder || project.directory,
          }
        : undefined;
    const row = this.s.put("workspace", {
      title: project.title,
      workspaceKind: "shared",
      projectId: project.id,
      root: project.directory,
      identity: project.identity,
      binding: project.binding,
      namespace: project.namespace ?? undefined,
      ...(ssh ? { ssh } : {}),
      ownerType: "project",
      ownerId: project.id,
      status: activeStatus,
      isolated: false,
    });
    this.s.patchQuiet(project.id, { workspaceId: row.id });
    return workspaceRef(row);
  }

  private managedRoot(root: string) {
    const home = realpathSync(this.s.home);
    return (
      containsPath(join(home, "copies"), root) ||
      containsPath(join(home, "workspaces"), root)
    );
  }

  createIsolated(
    project: Item,
    owner: Extract<WorkspaceOwner, { type: "conversation" | "task" | "run" }>,
    source: WorkspaceRef,
  ): WorkspaceRef {
    ensure(!source.ssh, "Select a local project for an isolated workspace", 403);
    this.verify(source);
    const base = join(this.s.home, "copies");
    mkdirSync(base, { recursive: true, mode: 0o700 });
    const folder = mkdtempSync(join(base, owner.id + "-"));
    const sourceRoot = source.root;
    const copyFilter = (path: string) => {
      if (path === sourceRoot) return true;
      if (
        ignoredFolders.includes(basename(path)) ||
        credentialPath(relative(sourceRoot, path))
      )
        return false;
      const stat = lstatSync(path);
      return stat.isDirectory() || (stat.isFile() && stat.nlink === 1);
    };
    let worktree = false;
    let branch: string | undefined;
    let gitView: WorkspaceRef["git"];
    try {
      if (
        existsSync(join(sourceRoot, ".git")) &&
        resolve(git(sourceRoot, "rev-parse", "--show-toplevel")) === sourceRoot
      ) {
        let head = "";
        try {
          head = git(sourceRoot, "rev-parse", "--verify", "HEAD");
        } catch {
          head = "";
        }
        if (head) {
          branch = "suo/" + owner.id;
          git(
            sourceRoot,
            "worktree",
            "add",
            "-b",
            branch,
            "--no-checkout",
            folder,
            head,
          );
          worktree = true;
          git(folder, "read-tree", head);
          git(folder, "checkout-index", "-a", "-f");
          const rawStatus = execFileSync(
            "git",
            [
              "-c",
              "core.hooksPath=/dev/null",
              "-c",
              "core.fsmonitor=false",
              "-C",
              sourceRoot,
              "status",
              "--porcelain=v1",
              "-z",
              "--untracked-files=all",
            ],
            {
              timeout: 30000,
              encoding: "utf8",
              stdio: ["ignore", "pipe", "pipe"],
            },
          );
          const entries = rawStatus.split("\0");
          for (let i = 0; i < entries.length; i++) {
            const entry = entries[i];
            if (!entry) continue;
            const code = entry.slice(0, 2);
            const rel = entry.slice(3);
            if (code.includes("R") || code.includes("C")) i++;
            if (!rel || credentialPath(rel)) continue;
            if (rel.split("/").some((part) => ignoredFolders.includes(part)))
              continue;
            const src = join(sourceRoot, rel);
            const dst = join(folder, rel);
            if (code[1] === "D" || !existsSync(src)) {
              rmSync(dst, { force: true, recursive: true });
              continue;
            }
            const stat = lstatSync(src);
            if (!stat.isFile()) continue;
            mkdirSync(dirname(dst), { recursive: true });
            copyFileSync(src, dst);
          }
          const common = source.git?.common ?? join(sourceRoot, ".git");
          if (
            resolve(git(folder, "rev-parse", "--path-format=absolute", "--git-common-dir")) ===
            common
          )
            gitView = {
              common,
              worktree: resolve(git(folder, "rev-parse", "--absolute-git-dir")),
            };
        }
      }
      if (!worktree)
        cpSync(sourceRoot, folder, { recursive: true, filter: copyFilter });
      const info = inspectDirectory(folder);
      const row = this.s.put("workspace", {
        title: `${project.title} 隔离副本`,
        workspaceKind: worktree ? "worktree" : "copy",
        projectId: project.id,
        root: info.directory,
        identity: info.identity,
        binding: project.binding,
        namespace: project.namespace ?? undefined,
        sourceWorkspaceId: source.id,
        sourceRoot,
        ownerType: owner.type,
        ownerId: owner.id,
        status: activeStatus,
        isolated: true,
        ...(worktree ? { worktree: true } : {}),
        ...(branch ? { branch } : {}),
        ...(gitView ? { git: gitView } : {}),
        conversationId: owner.type === "conversation" ? owner.id : undefined,
      });
      return workspaceRef(row);
    } catch (error) {
      if (worktree) {
        try {
          git(sourceRoot, "worktree", "remove", "--force", folder);
          if (branch) git(sourceRoot, "branch", "-D", branch);
        } catch {
          rmSync(folder, { recursive: true, force: true });
        }
      } else rmSync(folder, { recursive: true, force: true });
      throw error;
    }
  }

  createTemp(
    owner: Extract<WorkspaceOwner, { type: "task" | "conversation" | "run" }>,
  ): WorkspaceRef {
    const base = join(this.s.home, "workspaces");
    mkdirSync(base, { recursive: true, mode: 0o700 });
    const folder = mkdtempSync(join(base, "temp-"));
    const info = inspectDirectory(folder);
    const row = this.s.put("workspace", {
      title: "临时工作区",
      workspaceKind: "temp",
      projectId: null,
      root: info.directory,
      identity: info.identity,
      binding: "temp:" + uid("binding"),
      ownerType: owner.type,
      ownerId: owner.id,
      status: activeStatus,
      isolated: true,
      conversationId: owner.type === "conversation" ? owner.id : undefined,
    });
    return workspaceRef(row);
  }

  verify(workspace: WorkspaceRef): string {
    const row = this.s.get(workspace.id);
    ensure(
      row?.kind === "workspace" && row.status === activeStatus,
      "Workspace authorization changed; open the project again",
      403,
    );
    if (workspace.projectId) {
      const project = this.s.get(workspace.projectId);
      ensure(
        project?.kind === "project" &&
          project.binding === workspace.binding &&
          project.binding,
        "Project authorization expired; confirm the project directory again",
        403,
      );
    }
    if (workspace.ssh) return workspace.root;
    const info = inspectDirectory(workspace.root);
    ensure(
      sameDirectory(info, { directory: workspace.root, identity: workspace.identity }),
      "Workspace directory changed; confirm the directory again",
      409,
    );
    return info.directory;
  }

  context(workspace: WorkspaceRef) {
    const project = workspace.projectId
      ? this.s.get(workspace.projectId)
      : undefined;
    return {
      id: workspace.id,
      kind: workspace.kind,
      title: workspace.ssh
        ? `${workspace.ssh.user ? workspace.ssh.user + "@" : ""}${workspace.ssh.target}:${workspace.ssh.folder}`
        : workspace.kind === "shared"
          ? (project?.title ?? "Workspace")
          : workspace.kind === "temp"
            ? "临时工作区"
            : `${project?.title ?? "Project"} 隔离副本`,
      directory: workspace.root,
      ...(workspace.projectId ? { projectId: workspace.projectId } : {}),
      ...(project?.quotaMB && workspace.kind === "shared"
        ? { quotaMB: project.quotaMB }
        : {}),
      ...(workspace.ssh ? { ssh: true } : {}),
    };
  }

  release(id: string, options: { keepFiles?: boolean } = {}): void {
    const row = this.s.get(id);
    if (!row || row.kind !== "workspace" || row.status !== activeStatus) return;
    // Mark the grant unusable before touching the directory so no new tool call
    // can start while teardown removes an isolated or temporary workspace.
    this.s.patch(id, { status: "released", releasedAt: Date.now() });
    if (row.workspaceKind === "shared" || options.keepFiles) return;
    const root = String(row.root);
    if (row.workspaceKind === "worktree" && row.sourceRoot && row.branch) {
      if (!this.managedRoot(root)) return;
      try {
        git(String(row.sourceRoot), "worktree", "remove", "--force", root);
        git(String(row.sourceRoot), "branch", "-D", String(row.branch));
      } catch {
        rmSync(root, { recursive: true, force: true });
      }
      return;
    }
    if (this.managedRoot(root)) rmSync(root, { recursive: true, force: true });
  }

  releaseFor(
    owner: WorkspaceOwner,
    options: { keepFiles?: boolean } = {},
  ): string[] {
    const released: string[] = [];
    for (const row of this.s.all("workspace")) {
      if (
        row.status !== activeStatus ||
        row.workspaceKind === "shared" ||
        row.ownerType !== owner.type ||
        row.ownerId !== owner.id
      )
        continue;
      this.release(row.id, options);
      released.push(row.id);
    }
    return released;
  }
}

export { canonical, containsPath, inspectDirectory, sameDirectory } from "./paths.ts";
export type { Directory, WorkspaceKind, WorkspaceOwner, WorkspaceRef } from "../contracts/workspace.ts";
