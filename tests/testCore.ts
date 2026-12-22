import type { Suo } from "../packages/core/index.ts";
import type { Item } from "../packages/contracts/index.ts";
import { runSubagent } from "../packages/execution/subagentRun.ts";

export type TestCore = Suo & {
  task(
    conversationId: string,
    title: string,
    options?: Record<string, any>,
  ): Item;
  background(task: Item): Promise<void>;
  controlTask(id: string, operation: string, patch?: Record<string, any>): Item;
};

export function testCore(core: Suo): TestCore {
  const enriched = core as TestCore;
  enriched.task = (conversationId, title, options = {}) => {
    const {
      access = {},
      workspace,
      delegated = true,
      relation: _relation,
      batchId,
      ...rest
    } = options;
    const capability = {
      workspace:
        access.workspace ??
        (rest.projectId !== undefined || workspace !== undefined
          ? "read"
          : "none"),
      web: access.web ?? false,
      mcp: access.mcp ?? [],
      spawnSubagents: rest.capability?.spawnSubagents ?? delegated !== false,
      ...(rest.capability ?? {}),
    };
    const workspaceMode =
      rest.workspaceMode ??
      (workspace === "new" || workspace === "isolated"
        ? "isolated"
        : workspace === "temp"
          ? "temp"
          : "shared");
    const input = {
      ...rest,
      title,
      goal: rest.goal ?? title,
      capability,
      workspaceMode,
      auto: rest.auto ?? false,
    };
    return core.tasks.create(conversationId, input, {
      ...(batchId ? { batchId } : {}),
    });
  };
  enriched.background = (task) =>
    task.kind === "run" ? runSubagent(core, task) : core.tasks.background(task);
  enriched.controlTask = (id, operation, patch = {}) =>
    core.tasks.control(id, operation, patch);
  return enriched;
}
