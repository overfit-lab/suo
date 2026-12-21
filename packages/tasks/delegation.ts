import { TaskLimit } from "./limits.ts";
import { workerReply } from "./worker.ts";
import type { Item } from "../contracts/index.ts";

import type { Life } from "../core/life.ts";
import { verifyTask } from "../permissions/task.ts";
export async function runTaskChat(
  work: Life,
  task: Item,
  backend: string,
  instructions: string | undefined,
  signal: AbortSignal,
  branch?: string,
) {
  verifyTask(work.s, task);
  const { s, chats } = work;
  const target = task.targetChat;
  const files =
    task.relation === "worker"
      ? []
      : task.files.map((file: string) =>
          chats.copyFile(file, task.chat, target),
        );
  const message = s.add(
    target,
    "user",
    task.goal.slice(task.continuationAt).trim(),
    {
      task: task.id,
      from: task.chat,
      files,
    },
    "delegate",
    "running",
  );
  try {
    const result = await workerReply(
      work,
      task,
      message,
      backend,
      instructions,
      signal,
      branch,
    );
    s.updateMessage(message.id, result.limit?.status ?? "done");
    return result;
  } catch (error) {
    const problem = signal.aborted ? signal.reason : error;
    s.updateMessage(
      message.id,
      problem instanceof TaskLimit
        ? problem.status
        : signal.aborted
          ? "cancelled"
          : "failed",
    );
    throw error;
  }
}
