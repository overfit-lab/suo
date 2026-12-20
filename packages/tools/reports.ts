import { z } from "zod";
import { checkpointForAgent } from "../context/agentView.ts";
import { ensure } from "../storage/index.ts";
import type { Life } from "../core/life.ts";
import type { Item } from "../contracts/index.ts";
import { text, id, type Expose, type ToolScope } from "./index.ts";

export function reportTools(
  work: Life,
  chat: string,
  runId: string,
  worker: Item,
  scope: ToolScope,
  expose: Expose,
) {
  const { s } = work;
  expose(
    "progress_report",
    "Report task progress.",
    {
      progress: text.describe("Progress"),
      next: text.optional().describe("Next step to resume"),
    },
    (a) => {
      const task = work.controlTask(worker.id, "progress", a);
      return { checkpoint: checkpointForAgent(task.checkpoint) };
    },
  );
  expose(
    "result_submit",
    "Submit the completed task result and evidence.",
    {
      summary: text.trim().min(1).describe("Result and evidence"),
      files: z.array(id).optional().describe("Generated files to deliver"),
    },
    (a) => {
      for (const file of a.files || []) {
        const target = s.need(file, "file");
        ensure(
          target.chat === chat && target.runId === runId && target.generated,
          "请选择本次任务生成的文件",
        );
      }
      if (scope.outcome) scope.outcome({ submission: a });
      else s.patch(worker.id, { submission: a, question: null });
      return { submitted: true, files: a.files };
    },
  );
  expose(
    "input_request",
    "Request missing information.",
    {
      question: text.trim().min(1).describe("Question for the user"),
    },
    (a) => {
      if (scope.outcome) scope.outcome({ question: a.question });
      else s.patch(worker.id, { question: a.question, submission: null });
      return { requested: true };
    },
  );
}
