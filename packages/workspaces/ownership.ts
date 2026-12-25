import { isTerminalTaskStatus } from "../contracts/tasks.ts";
import type { WorkspaceOwner } from "../contracts/workspace.ts";
import type { Store } from "../storage/index.ts";
import type { Workspaces } from "./index.ts";

export type WorkspaceHost = {
  s: Store;
  workspaces: Workspaces;
  active?: Map<string, AbortController>;
  live?: Map<string, unknown>;
};

function ownerIsActive(work: WorkspaceHost, owner: WorkspaceOwner) {
  const { s } = work;
  if (owner.type === "task") {
    const task = s.get(owner.id);
    if (!task || task.kind !== "task") return false;
    if (task.runId && work.active?.has(String(task.runId))) return true;
    if (task.attemptId && work.active?.has(String(task.attemptId))) return true;
    if (work.active?.has(task.id)) return true;
    return !isTerminalTaskStatus(String(task.status));
  }
  if (owner.type === "run") {
    if (work.active?.has(owner.id)) return true;
    const run = s.get(owner.id);
    if (!run || run.kind !== "run") return false;
    return run.status !== "cancelled" && !run.closed;
  }
  return !!s.get(owner.id);
}

/** Release temp/isolated workspaces once their owner has fully stopped. */
export function finalizeOwnerWorkspaces(
  work: WorkspaceHost,
  owner: WorkspaceOwner,
) {
  if (ownerIsActive(work, owner)) return;
  work.workspaces.releaseFor(owner);
}
