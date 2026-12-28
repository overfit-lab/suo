import type { ToolHost } from "./types.ts";
import type { RunContext } from "../contracts/run.ts";
import type { Expose } from "./index.ts";
import { workspaceTools } from "./workspace.ts";

export function workspaceAccessTools(
  work: ToolHost,
  run: RunContext,
  expose: Expose,
  signal: AbortSignal,
) {
  if (!run.workspace || run.capability.workspace === "none") return;
  workspaceTools(expose, work, run, signal);
}
