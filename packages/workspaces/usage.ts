import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";
import {
  defaultProjectId,
  defaultProjectSettings,
} from "../contracts/project.ts";
import type { WorkspaceRef } from "../contracts/workspace.ts";
import { ensure, Problem, type Store } from "../storage/index.ts";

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
  const quota = store.need(defaultProjectId, "project").quotaMB;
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
