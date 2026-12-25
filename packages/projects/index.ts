import { accessSync, constants, mkdirSync } from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";
import {
  defaultProjectFields,
  defaultProjectId,
  defaultProjectSettings,
  projectDefaults,
  type ProjectKind,
} from "../contracts/project.ts";
import { sshNamespace, sshTargetSchema } from "../contracts/workspace.ts";
import { checkSshFolder } from "../host/paths.ts";
import { sshHosts } from "../host/ssh.ts";
import {
  builtInWorkspace,
  canonical,
  checkDirectory,
  containsPath,
  directoryPath,
  inspectDirectory,
  overlaps,
  sameDirectory,
} from "../workspaces/paths.ts";
import {
  workspaceRef,
  type Directory,
  type WorkspaceRef,
} from "../workspaces/index.ts";
import type { Workspaces } from "../workspaces/index.ts";
import { ensure, Problem, uid, type Store } from "../storage/index.ts";
import type { Item } from "../contracts/index.ts";

export function defaultProject(store: Store): Item {
  return store.need(defaultProjectId, "project");
}

export function validateProjectQuota(value: unknown) {
  ensure(
    typeof value === "number" &&
      value > 0 &&
      Number.isSafeInteger(value) &&
      Number.isSafeInteger(value * defaultProjectSettings.bytesPerMB),
    "Enter a valid space quota in MB, minimum 1.",
  );
}

function sameProjectDirectory(project: Item, target: Directory) {
  return sameDirectory(
    {
      directory: String(project.directory ?? ""),
      identity: String(project.identity ?? ""),
    },
    target,
  );
}

function defaultRoot(store: Store, input: unknown) {
  const builtIn = builtInWorkspace(store);
  const requested = input === "" || input === undefined ? builtIn : directoryPath(input);
  const directory = canonical(requested);
  ensure(requested !== builtIn || directory === builtIn, "Check the built-in workspace directory", 403);
  if (directory !== builtIn) checkDirectory(store, directory);
  ensure(
    !store
      .all("project")
      .some(
        (project) =>
          project.id !== defaultProjectId &&
          !project.namespace &&
          project.directory &&
          project.binding &&
          overlaps(String(project.directory), directory),
      ),
    "Choose a directory independent of bound projects",
    403,
  );
  try {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    accessSync(directory, constants.R_OK | constants.W_OK | constants.X_OK);
  } catch {
    throw new Problem("Check the default project directory and read/write permissions");
  }
  const target = inspectDirectory(directory);
  ensure(target.directory === directory, "Enter the real path of the directory");
  const previous = store.get(defaultProjectId);
  return {
    ...target,
    binding:
      previous?.binding && sameProjectDirectory(previous, target)
        ? String(previous.binding)
        : uid("binding"),
  };
}

export class Projects {
  private s: Store;
  private workspaces: Workspaces;

  constructor(store: Store, workspaces: Workspaces) {
    this.s = store;
    this.workspaces = workspaces;
  }

  list(): Item[] {
    return this.s.all("project");
  }

  get(id: string): Item {
    return this.s.need(id, "project");
  }

  workspace(projectId: string): WorkspaceRef | undefined {
    const project = this.s.get(projectId);
    if (!project || project.kind !== "project" || !project.binding) return;
    if (project.workspaceId) {
      const existing = this.workspaces.get(String(project.workspaceId));
      if (
        existing &&
        existing.binding === project.binding &&
        existing.root === project.directory
      )
        return existing;
    }
    return this.workspaces.ensureShared(project);
  }

  bootstrap(): Item {
    const current = this.s.get(defaultProjectId);
    if (current?.binding && current.directory) {
      const project = this.s.patchQuiet(defaultProjectId, {
        ...defaultProjectFields,
        quotaMB: current.quotaMB ?? defaultProjectSettings.quotaMB,
        proactive: current.proactive ?? "do",
      });
      const workspace = this.workspaces.ensureShared(project);
      return this.s.patchQuiet(defaultProjectId, { workspaceId: workspace.id });
    }
    const root = defaultRoot(this.s, "");
    const project = this.s.put(
      "project",
      {
        ...defaultProjectFields,
        quotaMB: current?.quotaMB ?? defaultProjectSettings.quotaMB,
        proactive: current?.proactive ?? "do",
        ...root,
      },
      defaultProjectId,
    );
    const workspace = this.workspaces.ensureShared(project);
    return this.s.patchQuiet(defaultProjectId, { workspaceId: workspace.id });
  }

  create(title: string, projectKind: ProjectKind): Item {
    ensure(title?.trim(), "Enter a project name");
    return this.s.put("project", {
      title: title.trim(),
      ...projectDefaults(projectKind),
    });
  }

  bind(projectId: string, target: Directory): Item {
    return this.s.tx(() => {
      const project = this.s.need(projectId, "project");
      ensure(
        !this.s
          .all("project")
          .some(
            (row) =>
              row.id !== project.id &&
              row.binding &&
              row.directory === target.directory &&
              (row.namespace ?? undefined) === (target.namespace ?? undefined),
          ),
        "This directory is already connected; choose an existing project",
        409,
      );
      const same = !!project.binding && sameProjectDirectory(project, target);
      ensure(
        !project.binding || same,
        "Remove the current authorization first",
        409,
      );
      if (project.workspaceId && !same)
        this.workspaces.release(String(project.workspaceId));
      const updated = this.s.patch(project.id, {
        ...target,
        namespace: target.namespace ?? null,
        binding: same ? project.binding : uid("binding"),
        workspaceId: undefined,
      });
      const workspace = this.workspaces.ensureShared(updated);
      return this.s.patch(updated.id, { workspaceId: workspace.id });
    });
  }

  async bindSsh(projectId: string, namespaceOwner: string): Promise<Item> {
    const project = this.s.need(projectId, "project");
    ensure(project.projectKind === "ssh", "Select an SSH project");
    const ssh = sshTargetSchema.parse({
      target: project.target,
      port: project.port ?? 22,
      ...(project.user ? { user: project.user } : {}),
      folder: project.folder,
    });
    checkSshFolder(ssh.folder);
    const host = await sshHosts(this.s).host(ssh, namespaceOwner);
    const info = await host.inspect(ssh.folder);
    return this.bind(projectId, {
      directory: info.directory,
      identity: info.identity,
      namespace: sshNamespace(ssh),
    });
  }

  configure(projectId: string, args: Record<string, unknown>): Item {
    return this.s.tx(() => {
      const project = this.s.need(projectId, "project");
      const changes: Record<string, unknown> = {};
      for (const key of ["proactive", "check", "programs"] as const)
        if (args[key] !== undefined) changes[key] = args[key];
      if (args.quotaMB !== undefined) {
        ensure(project.id === defaultProjectId, "请选择默认项目");
        validateProjectQuota(args.quotaMB);
        changes.quotaMB = args.quotaMB;
      }
      let moved = false;
      if (args.directory !== undefined) {
        ensure(project.id === defaultProjectId, "请选择默认项目");
        const root = defaultRoot(this.s, args.directory);
        moved = root.binding !== project.binding;
        Object.assign(changes, root);
        if (moved) {
          this.clearAccess(project.id);
          changes.check = "";
          changes.programs = [];
          for (const row of this.s.all("check"))
            if (row.projectId === project.id) this.s.del(row.id);
        }
      }
      let updated = this.s.patch(project.id, changes, project.revision);
      if (updated.binding && updated.directory) {
        if (
          project.workspaceId &&
          (moved || !this.workspaces.get(String(project.workspaceId)))
        )
          this.workspaces.release(String(project.workspaceId));
        const workspace = this.workspaces.ensureShared(updated);
        updated = this.s.patchQuiet(project.id, { workspaceId: workspace.id });
      }
      return updated;
    });
  }

  clearAccess(projectId: string): void {
    for (const norm of this.s.all("norm"))
      if (norm.projectId === projectId) this.s.del(norm.id);
  }

  unbind(projectId: string): Item {
    ensure(
      projectId !== defaultProjectId,
      "Change the directory in default project settings",
    );
    return this.s.tx(() => {
      const project = this.s.need(projectId, "project");
      if (project.workspaceId)
        this.workspaces.release(String(project.workspaceId));
      this.clearAccess(projectId);
      return this.s.patch(projectId, {
        directory: null,
        identity: null,
        binding: null,
        namespace: null,
        workspaceId: undefined,
        check: "",
        programs: [],
        proactive: "off",
      });
    });
  }

  directoryTarget(input: string): Directory {
    const target = inspectDirectory(directoryPath(input));
    checkDirectory(this.s, target.directory);
    const defaultDir = String(defaultProject(this.s).directory);
    ensure(
      !overlaps(target.directory, defaultDir),
      "Choose a project directory independent of the default project",
      403,
    );
    return target;
  }
}

export function projectWorkspace(store: Store, project?: Item): WorkspaceRef | undefined {
  if (!project || project.kind !== "project" || !project.workspaceId) return;
  const row = store.get(String(project.workspaceId));
  return row?.kind === "workspace" && row.status === "active"
    ? workspaceRef(row)
    : undefined;
}

const USAGE_TTL_MS = 30_000;
const usageCache = new Map<string, { bytes: number; measuredAt: number }>();

export async function workspaceUsageAsync(
  directory: string,
  stopAfter = Infinity,
): Promise<number> {
  let bytes = 0;
  const pending = [directory];
  while (pending.length) {
    const dir = pending.pop()!;
    let entries: string[];
    try {
      entries = await readdir(dir);
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === "ENOENT") continue;
      throw new Problem(
        "Check read permissions for files and directories in the default project",
      );
    }
    for (const name of entries) {
      const child = join(dir, name);
      let info;
      try {
        info = await lstat(child);
      } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code === "ENOENT") continue;
        throw new Problem(
          "Check read permissions for files and directories in the default project",
        );
      }
      if (info.isDirectory()) pending.push(child);
      else if (info.isFile()) {
        bytes += info.size;
        if (bytes > stopAfter) return bytes;
      }
    }
  }
  if (!Number.isFinite(stopAfter)) {
    usageCache.set(directory, { bytes, measuredAt: Date.now() });
  }
  return bytes;
}

export function recordWorkspaceUsageDelta(directory: string, delta: number) {
  const cached = usageCache.get(directory);
  if (!cached) return;
  cached.bytes = Math.max(0, cached.bytes + delta);
}

export function invalidateWorkspaceUsage(directory?: string) {
  if (directory) usageCache.delete(directory);
  else usageCache.clear();
}

export async function checkWorkspaceGrowthAsync(
  store: Store,
  workspace: WorkspaceRef,
  growth: number,
): Promise<void> {
  if (
    workspace.projectId !== defaultProjectId ||
    workspace.isolated ||
    growth <= 0
  )
    return;
  const quota = defaultProject(store).quotaMB;
  const remaining =
    Number(quota) * defaultProjectSettings.bytesPerMB - growth;
  ensure(
    remaining >= 0,
    `Writing would exceed the default project ${quota} MB space quota; remove files or increase the quota.`,
    413,
  );
  const cached = usageCache.get(workspace.root);
  const current =
    cached &&
    Date.now() - cached.measuredAt < USAGE_TTL_MS &&
    cached.bytes <= remaining
      ? cached.bytes
      : await workspaceUsageAsync(workspace.root, remaining);
  ensure(
    current <= remaining,
    `Writing would exceed the default project ${quota} MB space quota; remove files or increase the quota.`,
    413,
  );
}

export { containsPath };
