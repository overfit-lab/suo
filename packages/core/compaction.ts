import { join } from "node:path";
import { transportOf } from "../contracts/models.ts";
import { digest, ensure } from "../storage/index.ts";
import { currentSession } from "../runtimes/conversationSession.ts";
import { compactPi } from "../runtimes/pi.ts";
import { sessionRoot } from "../runtimes/session.ts";
import { Budget } from "../autonomy/budget.ts";
import { compactionInstructions } from "../context/identifiers.ts";
import { rememberPreLoss } from "../learning/signals.ts";
import type { Life } from "./life.ts";
import type { Item } from "../contracts/index.ts";

export async function compactConversation(work: Life, conversationId: string) {
  const { s: store } = work;
  const conversation = store.need(conversationId, "conversation");
  const session = currentSession(store, conversationId);
  ensure(
    session && !conversation.archived && transportOf(session.backend) === "pi",
    "请先在支持压缩的对话中发送消息",
    409,
  );
  const existing = ["queued", "running"].flatMap((status) =>
    store.byStatus("compaction", status, conversationId),
  );
  if (existing.length) return { message: "上下文压缩已安排" };
  const operation = store.put("compaction", {
    conversationId,
    nativeId: session.id,
    sessionId: session.sessionId,
    status: "queued",
    afterSeq: conversation.lastSeq,
  });
  rememberPreLoss(store, conversationId);
  if (
    work.live.has(conversationId) ||
    store.queue().some((row) => row.conversationId === conversationId)
  ) {
    work.scheduleDrain();
    return { message: "本轮结束后压缩上下文" };
  }
  return executeCompaction(work, operation);
}

export async function executeCompaction(work: Life, operation: Item) {
  const { s: store } = work;
  const { conversationId, id, afterSeq } = operation;
  if (work.live.has(conversationId)) {
    work.scheduleDrain();
    return { message: "本轮结束后压缩上下文" };
  }
  const session = currentSession(store, conversationId);
  const controller = new AbortController();
  work.active.set(id, controller);
  work.live.set(conversationId, {
    id,
    conversationId,
    text: "",
    parts: [],
    afterSeq,
  });
  try {
    if (
      !session ||
      session.id !== operation.nativeId ||
      session.sessionId !== operation.sessionId ||
      store.need(conversationId).archived ||
      digest(work.runtime.scope(session.backend)) !== session.account
    ) {
      store.patch(id, { status: "expired" });
      return { message: "对话已变化，已跳过本次压缩" };
    }
    store.patch(id, { status: "running" });
    const instructions = compactionInstructions({
      messages: store.messages(conversationId, undefined, 80),
      commitments: store.byStatus("commitment", "active", conversationId),
      tasks: store.all("task", conversationId, 20),
    });
    const applied = await compactPi(
      work.runtime,
      session.backend,
      join(sessionRoot(store), session.folder),
      session.sessionId,
      {
        signal: controller.signal,
        budget: new Budget(store, id, conversationId, "interactive"),
        instructions,
      },
    );
    controller.signal.throwIfAborted();
    if (applied && currentSession(store, conversationId)?.id === session.id) {
      store.patch(conversationId, { contextUsage: null });
      store.patch(session.id, { delivered: null });
    }
    store.patch(id, { status: applied ? "completed" : "skipped" });
    return { message: applied ? "上下文已压缩" : "当前上下文无需压缩" };
  } catch (error) {
    store.patch(id, {
      status: controller.signal.aborted ? "cancelled" : "failed",
    });
    throw error;
  } finally {
    if (work.live.get(conversationId)?.id === id)
      work.live.delete(conversationId);
    work.active.delete(id);
    store.emit("run.settled", conversationId, id);
    work.scheduleDrain();
  }
}
