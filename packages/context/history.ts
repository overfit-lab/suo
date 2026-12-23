import { rewindFiles } from "../policy/snapshots.ts";
import type { Conversations } from "../conversations/index.ts";
import {
  conversationHistoryPort,
  taskMessageId,
  trimHistory as trimConversationHistory,
} from "../conversations/mutations.ts";
import {
  isUserSource,
  rewindMessage,
  type Item,
  type Message,
} from "../contracts/index.ts";
import { ensure, uid, type Store } from "../storage/index.ts";
import { bindingKey } from "../runtimes/conversationSession.ts";
import { invalidateSessions } from "../runtimes/session.ts";
import { timelineEnd } from "./timeline.ts";

export function clearContext(store: Store, id: string) {
  return store.tx(() => {
    const conversation = store.need(id, "conversation");
    ensure(
      !conversation.archived && !conversationHistoryPort(store).busy(id),
      "请先处理正在执行或排队的消息",
      409,
    );
    invalidateSessions(store, id);
    if (store.get(bindingKey(id))) store.del(bindingKey(id));
    const marker = store.add(
      id,
      "system",
      "已清空上下文，之前的聊天记录仍可查看",
      { contextReset: true },
    );
    store.patch(id, {
      historyRevision: (conversation.historyRevision ?? 0) + 1,
      contextUsage: null,
      contextAfter: timelineEnd(store, id),
      contextStart: marker.seq,
    });
    return { message: marker.text };
  });
}

export function rewind(this: Conversations, id: string, input: unknown) {
  const body = rewindMessage.parse(input);
  const s = this.s;
  return s.once("rewind:" + id + ":" + body.clientMessageId, body, () => {
    const conversation = s.need(id, "conversation");
    ensure(!conversation.archived, "无法修改只读对话", 409);
    ensure(
      s.messages(id, undefined, 1)[0]?.id === body.lastMessageId,
      "对话中有新消息，请核对后再试",
      409,
    );
    ensure(
      !conversationHistoryPort(s).busy(id),
      "请先处理正在回复、排队或等待审批的消息",
      409,
    );
    const selected = s.msg(body.messageId);
    ensure(selected.conversationId === id, "消息不属于当前对话");
    const anchor =
      body.mode === "retry" ? s.msg(selected.meta.replyTo || "") : selected;
    const keepAnswer = body.mode === "rewind" && anchor.role === "assistant";
    ensure(
      keepAnswer ||
        (anchor.conversationId === id &&
          anchor.role === "user" &&
          isUserSource(anchor.source) &&
          !anchor.meta.suppressed),
      "只能修改自己的消息",
    );
    if (body.mode === "retry")
      ensure(
        selected.role !== "user" && selected.seq > anchor.seq,
        "请选择助手的回复",
      );
    const through = anchor.seq - (keepAnswer ? 0 : 1);
    ensure(
      through >= (conversation.contextStart ?? 0),
      "请选择清空上下文之后的消息",
      409,
    );
    if (body.mode !== "rewind") {
      const run = selected.meta.runId ? s.get(selected.meta.runId) : undefined;
      if (
        body.mode === "retry" &&
        ["failed", "interrupted"].includes(anchor.status) &&
        (run?.delivery === "unsent" || (!run && anchor.status === "failed"))
      ) {
        s.updateMessage(anchor.id, "queued");
        return {
          conversationId: id,
          through: conversation.lastSeq,
          historyRevision: conversation.historyRevision,
          messageId: anchor.id,
        };
      }
      ensure(
        body.mode === "edit" ||
          (run?.delivery !== "unknown" &&
            (anchor.status !== "interrupted" || !!run)),
        "请先核实上一次请求的执行结果",
        409,
      );
      const fork = this.new({
        forkFrom: {
          conversationId: id,
          throughSeq:
            through > (conversation.contextStart ?? 0) ? through : undefined,
        },
        workspaceMode: conversation.workspaceMode,
        backend: conversation.backend || undefined,
      });
      this.change(fork.id, {
        model: conversation.model ?? null,
        effort: conversation.effort ?? null,
        permission: conversation.permission,
      });
      const replacement = this.send(fork.id, {
        clientMessageId: uid(),
        text: body.mode === "edit" ? body.text : anchor.text,
        attachmentIds: (anchor.meta.files ?? []).map((file: string) =>
          this.copyFile(file, id, fork.id),
        ),
      });
      return {
        conversationId: fork.id,
        through,
        historyRevision: fork.historyRevision,
        messageId: replacement.messageId,
      };
    }
    ensure(through < conversation.lastSeq, "已在对话末尾");
    ensure(
      !s.all("task", id).some((task) => {
        const messageId = taskMessageId(task);
        return (
          messageId &&
          ["queued", "running"].includes(task.status) &&
          s.msg(messageId).conversationId === id &&
          s.msg(messageId).seq > through
        );
      }),
      "请先处理将回退的消息所委派的任务",
      409,
    );
    const historyRevision = (conversation.historyRevision || 0) + 1;
    const removed = trimConversationHistory(
      s,
      conversation,
      through,
      anchor,
      historyRevision,
    );
    rewindFiles(s, id, removed);
    return {
      conversationId: id,
      historyRevision,
      through,
      messageId: undefined,
    };
  });
}

export function trimHistory(
  this: Conversations,
  conversation: Item,
  through: number,
  anchor: Message,
  historyRevision: number,
) {
  return trimConversationHistory(
    this.s,
    conversation,
    through,
    anchor,
    historyRevision,
  );
}
