import {
  applyRestoreSteps,
  prepareRewind,
  rollbackRestoreSteps,
} from "../workspaces/snapshots.ts";
import type { Conversations } from "./index.ts";
import {
  conversationHistoryPort,
  taskMessageId,
  trimHistory as trimConversationHistory,
} from "./mutations.ts";
import {
  isUserSource,
  rewindMessage,
  type Item,
  type Message,
} from "../contracts/index.ts";
import { digest, ensure, type Store } from "../storage/index.ts";
import { bindingKey } from "../runtimes/conversationSession.ts";
import { invalidateSessions } from "../runtimes/session.ts";
import { timelineEnd } from "../context/timeline.ts";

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
    store.events.emit("conversation.cleared", { conversationId: id });
    return { message: marker.text };
  });
}

function validateRewind(
  s: Store,
  id: string,
  body: ReturnType<typeof rewindMessage.parse>,
) {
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
  if (body.mode === "rewind") {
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
  }
  return { conversation, selected, anchor, through };
}

export async function rewind(
  this: Conversations,
  id: string,
  input: unknown,
) {
  const body = rewindMessage.parse(input);
  const s = this.s;
  const requestKey = "rewind:" + id + ":" + body.clientMessageId;
  const bodyHash = digest(body);
  const existing = s.db
    .prepare("SELECT hash,response FROM requests WHERE key=?")
    .get(requestKey) as { hash?: string; response?: string } | undefined;
  if (existing) {
    ensure(
      bodyHash === existing.hash,
      "The same request ID has different content",
      409,
    );
    return JSON.parse(String(existing.response));
  }

  if (body.mode === "retry") {
    return s.once(requestKey, body, () => {
      const { conversation, selected, anchor } = validateRewind(s, id, body);
      const run = selected.meta.runId ? s.get(selected.meta.runId) : undefined;
      ensure(
        run?.delivery !== "unknown" &&
          (anchor.status !== "interrupted" || !!run),
        "请先核实上一次请求的执行结果",
        409,
      );
      ensure(
        ["failed", "interrupted"].includes(anchor.status) &&
          (run?.delivery === "unsent" ||
            (!run && anchor.status === "failed")),
        "仅未送达的提问可以直接重发，其余请回退到提问后修改再发送",
        409,
      );
      s.updateMessage(anchor.id, "queued");
      return {
        conversationId: id,
        through: conversation.lastSeq,
        historyRevision: conversation.historyRevision,
        messageId: anchor.id,
      };
    });
  }

  const { through } = validateRewind(s, id, body);
  const removedIds = new Set(
    (
      s.db
        .prepare("SELECT id FROM messages WHERE conversation=? AND seq>?")
        .all(id, through) as { id: string }[]
    ).map((row) => String(row.id)),
  );
  const prepared = await prepareRewind(s, id, removedIds);
  const changed = await applyRestoreSteps(prepared.steps);
  try {
    return s.once(requestKey, body, () => {
      const { conversation, anchor, through: latestThrough } = validateRewind(
        s,
        id,
        body,
      );
      const historyRevision = (conversation.historyRevision || 0) + 1;
      trimConversationHistory(
        s,
        conversation,
        latestThrough,
        anchor,
        historyRevision,
      );
      for (const row of prepared.rows) {
        if (s.get(row.id)) s.del(row.id);
      }
      s.events.emit("conversation.rewound", {
        conversationId: id,
        through: latestThrough,
      });
      return {
        conversationId: id,
        historyRevision,
        through: latestThrough,
        messageId: undefined,
      };
    });
  } catch (error) {
    await rollbackRestoreSteps(changed);
    throw error;
  }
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
