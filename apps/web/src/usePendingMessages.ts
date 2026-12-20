import { useEffect, useMemo, useState } from "react";
import { ApiError, api, flash, query, refresh, type Message } from "./api";
import {
  createRequest,
  mergeMessage,
  pendingMessages,
  type Feed,
  type MessageDraft,
  type MessageReceipt,
  type PendingFailure,
  type PendingMessage,
} from "./messaging";

interface PendingOptions {
  chatId: string;
  messages: Message[];
  focusRevision?: number;
  historyRevision?: number;
}

export function usePendingMessages({
  chatId,
  messages,
  focusRevision,
  historyRevision,
}: PendingOptions) {
  const [items, setItems] = useState<PendingMessage[]>([]);
  const visible = useMemo(
    () => pendingMessages(items, messages),
    [items, messages],
  );

  useEffect(() => {
    if (visible.length === items.length) return;
    setItems(visible);
  }, [visible, items]);

  function accept(receipt: MessageReceipt, pending: PendingMessage) {
    query.setQueryData<Feed>(["messages", chatId], (feed) =>
      feed ? mergeMessage(feed, receipt.message) : feed,
    );
    setItems((current) =>
      current.filter(
        (item) => item.clientMessageId !== pending.clientMessageId,
      ),
    );
    if (pending.mode === "steer" && receipt.delivery === "queued")
      flash("已作为新消息发送");
    refresh();
  }

  function fail(clientMessageId: string, error: unknown) {
    const failure: PendingFailure =
      error instanceof ApiError
        ? { reason: error.message, status: error.status }
        : {
            reason: error instanceof Error ? error.message : "发送失败",
            status: 0,
          };
    setItems((current) =>
      current.map((item) =>
        item.clientMessageId === clientMessageId
          ? { ...item, state: "failed", failure }
          : item,
      ),
    );
  }

  async function deliver(pending: PendingMessage) {
    try {
      const receipt = await api<MessageReceipt>(
        `conversations/${chatId}/messages`,
        pending.request,
      );
      accept(receipt, pending);
    } catch (error) {
      fail(pending.clientMessageId, error);
    }
  }

  function send(draft: MessageDraft) {
    const clientMessageId = crypto.randomUUID();
    const pending: PendingMessage = {
      clientMessageId,
      text: draft.text,
      attachments: draft.attachments,
      replyTo: draft.replyTo,
      mode: draft.mode,
      createdAt: Date.now(),
      state: "sending",
      request: createRequest(draft, clientMessageId, {
        focusRevision,
        historyRevision,
      }),
    };
    setItems((current) => [...current, pending]);
    void deliver(pending);
  }

  function retry(clientMessageId: string) {
    const pending = items.find(
      (item) => item.clientMessageId === clientMessageId,
    );
    if (!pending || pending.state !== "failed") return;
    const rejected =
      pending.failure !== undefined &&
      pending.failure.status >= 400 &&
      pending.failure.status < 500;
    if (!rejected) {
      const next: PendingMessage = {
        ...pending,
        state: "sending",
        failure: undefined,
      };
      setItems((current) =>
        current.map((item) =>
          item.clientMessageId === clientMessageId ? next : item,
        ),
      );
      void deliver(next);
      return;
    }
    const nextId = crypto.randomUUID();
    const draft: MessageDraft = {
      text: pending.text,
      projectId: pending.request.projectId,
      attachments: pending.attachments,
      replyTo: pending.replyTo,
      mode: pending.mode,
    };
    const next: PendingMessage = {
      ...pending,
      clientMessageId: nextId,
      createdAt: Date.now(),
      state: "sending",
      failure: undefined,
      request: createRequest(draft, nextId, {
        focusRevision,
        historyRevision,
      }),
    };
    setItems((current) =>
      current.map((item) =>
        item.clientMessageId === clientMessageId ? next : item,
      ),
    );
    void deliver(next);
  }

  function discard(clientMessageId: string) {
    setItems((current) =>
      current.filter((item) => item.clientMessageId !== clientMessageId),
    );
  }

  function clear() {
    setItems([]);
  }

  return { pending: visible, send, retry, discard, clear };
}
