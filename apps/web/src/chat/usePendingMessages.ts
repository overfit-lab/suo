import { useEffect, useMemo, useState } from "react";
import { ApiError, api, query, type Message } from "../api/api";
import type {
  MessageDraft,
  MessageReceipt,
} from "../../../../packages/contracts/http.ts";
import { queryKeys } from "../api/queryKeys";
import {
  createRequest,
  mergeMessage,
  pendingMessages,
  updateLatestFeed,
  type FeedPages,
  type PendingFailure,
  type PendingMessage,
} from "./messaging";

interface PendingOptions {
  conversationId: string;
  messages: Message[];
  historyRevision?: number;
}

export function usePendingMessages({
  conversationId,
  messages,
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
    query.setQueryData<FeedPages>(
      queryKeys.messages(conversationId),
      (pages) =>
        updateLatestFeed(pages, (feed) =>
          mergeMessage(feed, receipt.message, receipt.runId),
        ),
    );
    setItems((current) =>
      current.filter(
        (item) => item.clientMessageId !== pending.clientMessageId,
      ),
    );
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
        `conversations/${conversationId}/messages`,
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
