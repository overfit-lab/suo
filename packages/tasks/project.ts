import { workerReply } from "./worker.ts";
import type { Item } from "../contracts/index.ts";
import { branchReply } from "../core/agent.ts";
import type { Life } from "../core/life.ts";
import { verifyTask } from "../permissions/task.ts";
import { ensure } from "../storage/index.ts";

export function projectBusy(work: Life, chat: string, except?: string) {
  return (
    work.live.has(chat) ||
    work.s
      .byStatus("task", "running")
      .some(
        (t) =>
          t.id !== except && t.relation === "project" && t.targetChat === chat,
      )
  );
}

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
      topic: s.need(target).focus,
      from: task.chat,
      files,
    },
    "delegate",
    "running",
  );
  try {
    if (task.relation !== "project") {
      const result = await workerReply(
        work,
        task,
        message,
        backend,
        instructions,
        signal,
        branch,
      );
      s.updateMessage(message.id, "done");
      return result;
    }
    const reply = await branchReply(
      work,
      message,
      backend,
      signal,
      instructions,
      task.runId,
      branch,
      task,
    );
    signal.throwIfAborted();
    ensure(reply, "项目对话未返回结果");
    const latest = s.need(task.id, "task");
    const results: string[] =
      latest.submission?.files ?? reply.meta.files ?? [];
    const delivered = results.map((file) =>
      chats.copyFile(file, target, task.chat),
    );
    s.updateMessage(message.id, "done");
    return {
      text: latest.submission?.summary || reply.text,
      question: latest.question,
      files: delivered,
      submitted: true,
    };
  } catch (error) {
    s.updateMessage(message.id, signal.aborted ? "cancelled" : "failed");
    throw error;
  }
}
