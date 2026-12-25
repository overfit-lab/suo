import { join } from "node:path";
import { ensure, Problem, type Store } from "../storage/index.ts";
import {
  workspaceRef,
  Workspaces,
  type WorkspaceRef,
} from "../workspaces/index.ts";
import { credentialPath } from "./paths.ts";
import {
  captureTree,
  diffTrees,
  EMPTY_TREE,
  ensureShadowRepo,
  excludedPath,
  gitAvailable,
  hashDiskFile,
  lsTreeSingle,
  writeFileVersion,
  type Change,
  type Version,
} from "./shadowGit.ts";
import type { Item } from "../contracts/index.ts";

export { gitAvailable } from "./shadowGit.ts";

export type FileRestoreStep = {
  gitDir: string;
  root: string;
  path: string;
  current?: Version;
  value?: Version;
};

export type PreparedRewind = {
  rows: Item[];
  steps: FileRestoreStep[];
};

async function planRestore(s: Store, rows: Item[]): Promise<FileRestoreStep[]> {
  const pending = new Map<string, FileRestoreStep>();
  const workspaces = new Workspaces(s);
  for (const row of rows) {
    const changes = (row.changes as Change[]).filter(
      ({ path }) => !excludedPath(path) && !credentialPath(path),
    );
    if (!changes.length) continue;
    const grant = row.grant as WorkspaceRef;
    const workspace = workspaces.require(grant.id);
    workspaces.verify(workspace);
    const gitDir = await ensureShadowRepo(s, workspace);
    for (const { path, before, after } of changes) {
      const file = join(workspace.root, path);
      const entry = pending.get(file);
      const current = entry
        ? entry.value
        : await hashDiskFile(gitDir, workspace.root, path, true);
      ensure(
        current?.hash === after,
        `The file was modified by another operation; check ${path} first`,
        409,
      );
      pending.set(file, {
        gitDir,
        root: workspace.root,
        path,
        current: entry ? entry.current : current,
        value: before,
      });
    }
  }
  return [...pending.values()];
}

export async function applyRestoreSteps(
  steps: FileRestoreStep[],
): Promise<FileRestoreStep[]> {
  const changed: FileRestoreStep[] = [];
  try {
    for (const step of steps) {
      await writeFileVersion(step.gitDir, step.root, step.path, step.value);
      changed.push(step);
    }
    return changed;
  } catch (error) {
    await rollbackRestoreSteps(changed);
    throw error;
  }
}

export async function rollbackRestoreSteps(
  changed: FileRestoreStep[],
): Promise<void> {
  for (const step of [...changed].reverse()) {
    await writeFileVersion(step.gitDir, step.root, step.path, step.current);
  }
}

export function snapshotList(s: Store) {
  const rows = s.db
    .prepare(
      `SELECT snapshot.id, project.id AS projectId, snapshot.payload->>'created' AS created,
              snapshot.payload->>'revision' AS revision
       FROM items snapshot JOIN items project ON project.id=snapshot.payload->>'projectId'
       WHERE snapshot.kind='snapshot' AND project.kind='project'
         AND project.payload->>'binding'=snapshot.payload->>'$.grant.binding'
       ORDER BY snapshot.updated DESC`,
    )
    .all();
  return rows.map((value) => {
    const row =
      value && typeof value === "object"
        ? (value as Record<string, unknown>)
        : {};
    return {
      id: String(row.id),
      projectId: String(row.projectId),
      created: Number(row.created),
      revision: Number(row.revision),
    };
  });
}

export async function checkpoint(
  s: Store,
  conversationId: string,
  project: Item,
) {
  if (!(await gitAvailable()))
    throw new Problem(
      "Git is required for workspace snapshots; install git to enable checkpoints",
      501,
    );
  const workspaceRow = s.get(String(project.workspaceId ?? ""));
  ensure(workspaceRow?.kind === "workspace", "Select a connected local project");
  const grant = workspaceRef(workspaceRow);
  ensure(!grant.ssh, "Select a connected local directory");
  new Workspaces(s).verify(grant);
  const tree = await captureTree(s, grant);
  return s.put("snapshot", {
    conversationId,
    projectId: project.id,
    workspaceId: grant.id,
    grant,
    tree,
    title: project.title,
  });
}

export async function restore(s: Store, row: Item) {
  if (!(await gitAvailable()))
    throw new Problem(
      "Git is required for workspace snapshots; install git to enable restore",
      501,
    );
  const project = row.projectId ? s.get(String(row.projectId)) : undefined;
  ensure(
    project?.binding && project.binding === row.grant?.binding,
    "Snapshot authorization changed; confirm the project directory again",
    403,
  );
  const workspace = new Workspaces(s).require(
    String(row.workspaceId ?? row.grant?.id),
  );
  ensure(!workspace.ssh, "Select a connected local directory");
  new Workspaces(s).verify(workspace);
  const gitDir = await ensureShadowRepo(s, workspace);
  const currentTree = await captureTree(s, workspace);
  const targetTree = String(row.tree || EMPTY_TREE);
  const changes = await diffTrees(gitDir, targetTree, currentTree);
  const steps = await planRestore(s, [{ ...row, changes }]);
  const changed = await applyRestoreSteps(steps);
  try {
    const backup = s.put("snapshot", {
      conversationId: row.conversationId,
      projectId: row.projectId,
      workspaceId: workspace.id,
      grant: workspace,
      tree: currentTree,
      title: row.title,
    });
    return { count: changed.length, backup: backup.id };
  } catch (error) {
    await rollbackRestoreSteps(changed);
    throw error;
  }
}

type Observation = {
  scope: string;
  gitDir: string;
  path?: string;
  tree?: string;
  overrides: Map<string, Version | undefined>;
};
const active = new WeakMap<Store, Set<Observation>>();

async function versionAt(
  observation: Observation,
  path: string,
): Promise<Version | undefined> {
  if (observation.overrides.has(path)) return observation.overrides.get(path);
  return observation.tree
    ? lsTreeSingle(observation.gitDir, observation.tree, path)
    : undefined;
}

async function synchronize(target: Observation, source: Observation) {
  if (target.scope !== source.scope) return;
  if (target.path && source.path && target.path !== source.path) return;
  if (!target.path && !source.path) {
    target.tree = source.tree;
    target.overrides = new Map(source.overrides);
    return;
  }
  if (!target.path && source.path) {
    target.overrides.set(source.path, source.overrides.get(source.path));
    return;
  }
  if (target.path && !source.path) {
    target.overrides.set(target.path, await versionAt(source, target.path));
  }
}

export type Finish = (completed?: boolean) => Promise<void>;
export type Track = (path?: string) => Promise<Finish | undefined>;

export function fileTracker(
  s: Store,
  conversationId: string,
  source: string | undefined,
  grant: WorkspaceRef,
): Track {
  if (!source || grant.ssh) return async () => undefined;
  const scope = JSON.stringify([
    conversationId,
    source,
    grant.root,
    grant.identity,
    grant.projectId,
    grant.binding,
  ]);
  const running = active.get(s) ?? new Set<Observation>();
  active.set(s, running);
  return async (path) => {
    if (!(await gitAvailable())) return undefined;
    if (path && (excludedPath(path) || credentialPath(path))) return undefined;
    const gitDir = await ensureShadowRepo(s, grant);
    const observation: Observation = {
      scope,
      gitDir,
      path,
      overrides: new Map(),
    };
    const covered = [...running].some(
      (other) => other.scope === scope && (!other.path || other.path === path),
    );
    if (!covered) {
      if (path) {
        observation.overrides.set(
          path,
          await hashDiskFile(gitDir, grant.root, path, true),
        );
      } else {
        observation.tree = await captureTree(s, grant);
      }
    }
    for (const other of running) await synchronize(observation, other);
    running.add(observation);
    return async (completed = true) => {
      if (!running.delete(observation) || !completed) return;
      let changes: Change[];
      let afterSource: Observation;
      if (path) {
        const after = await hashDiskFile(gitDir, grant.root, path, true);
        const before = observation.overrides.get(path);
        changes =
          before?.hash !== after?.hash
            ? [{ path, before, after: after?.hash }]
            : [];
        afterSource = {
          scope,
          gitDir,
          path,
          overrides: new Map([[path, after]]),
        };
      } else {
        const afterTree = await captureTree(s, grant);
        const byPath = new Map(
          (await diffTrees(gitDir, observation.tree ?? EMPTY_TREE, afterTree)).map(
            (change) => [change.path, change],
          ),
        );
        for (const [overridePath, before] of observation.overrides) {
          if (excludedPath(overridePath) || credentialPath(overridePath))
            continue;
          const after = await lsTreeSingle(gitDir, afterTree, overridePath);
          if (before?.hash === after?.hash) byPath.delete(overridePath);
          else
            byPath.set(overridePath, {
              path: overridePath,
              before,
              after: after?.hash,
            });
        }
        changes = [...byPath.values()];
        afterSource = {
          scope,
          gitDir,
          tree: afterTree,
          overrides: new Map(),
        };
      }
      if (changes.length)
        s.put("fileChange", {
          conversationId,
          source,
          grant,
          changes,
          order: s.cursor() + 1,
        });
      for (const other of running) await synchronize(other, afterSource);
    };
  };
}

export async function prepareRewind(
  s: Store,
  conversationId: string,
  removed: Set<string>,
): Promise<PreparedRewind> {
  if (!(await gitAvailable())) return { rows: [], steps: [] };
  const rows = s
    .all("fileChange", conversationId)
    .filter((row) => removed.has(row.source))
    .sort((left, right) => right.order - left.order);
  if (!rows.length) return { rows: [], steps: [] };
  const steps = await planRestore(s, rows);
  return { rows, steps };
}

export async function rewindFiles(
  s: Store,
  conversationId: string,
  removed: Set<string>,
): Promise<void> {
  const { rows, steps } = await prepareRewind(s, conversationId, removed);
  if (!rows.length) return;
  const changed = await applyRestoreSteps(steps);
  try {
    s.tx(() => {
      for (const row of rows) s.del(row.id);
    });
  } catch (error) {
    await rollbackRestoreSteps(changed);
    throw error;
  }
}
