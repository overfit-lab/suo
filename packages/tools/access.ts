import { mainConversationId } from "../contracts/conversation.ts";
import { taskTarget } from "../contracts/tasks.ts";
import { z } from "zod";
import { capabilityRequest, type Item } from "../contracts/index.ts";
import { delegationBudget } from "../autonomy/limits.ts";
import { taskView } from "../tasks/index.ts";
import type { ToolHost } from "./types.ts";
import type { RunContext } from "../contracts/run.ts";
import type { Expose } from "./index.ts";
import { id, text } from "./index.ts";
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

export function createTaskTool(
  work: ToolHost,
  run: RunContext,
  expose: Expose,
) {
  expose(
    "create_task",
    "Create a task that runs in the background. Specify its project and capability explicitly; workspace access defaults to none.",
    {
      title: text,
      goal: text.describe("Goal, constraints and acceptance criteria"),
      projectId: id.min(1).optional().describe("Project for this task"),
      workspaceMode: z
        .enum(["shared", "isolated", "temp"])
        .default("shared")
        .describe("Workspace mode for the task"),
      capability: capabilityRequest
        .describe("Workspace, web, connector and subagent capability")
        .default({
          workspace: "none",
          web: false,
          mcp: [],
          spawnSubagents: false,
        }),
      auto: z.boolean().default(true).describe("false records the task only"),
      target: taskTarget,
      notify: z
        .enum(["on_done", "on_all_done", "note", "none"])
        .optional()
        .describe(
          "on_done wake the origin conversation, on_all_done merge a batch, note adds a conversation note, none stays quiet",
        ),
      model: z.string().trim().min(1).max(300).optional(),
      effort: z.string().trim().min(1).max(100).optional(),
      files: z.array(id).optional().describe("Attached file IDs"),
      budget: delegationBudget.optional(),
    },
    async (args) => {
      const conversationId = run.conversationId ?? mainConversationId;
      const task = await work.tasks.create(conversationId, args, {
        run,
        messageId: run.messageId,
      });
      work.scheduleDrain();
      return taskView(task, work.s.prefs().timezone);
    },
  );
}

export function taskViewForAgent(work: ToolHost, task: Item, now = Date.now()) {
  return taskView(task, work.s.prefs().timezone, now);
}
