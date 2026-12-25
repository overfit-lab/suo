import { useEffect, useRef } from "react";
import { query, refresh, type ShellSnapshot } from "./api";
import { invalidationKeys, type ServerEvent } from "./eventRouting";
import { applyDelta, updateLatestFeed, type FeedPages } from "../chat/messaging";
import { queryKeys } from "./queryKeys";
import type { DeltaEvent } from "../../../../packages/contracts/events.ts";

export function useEvents(
  data: ShellSnapshot | undefined,
  connect: (online: boolean) => void,
) {
  const ready = !!data;
  const cursorRef = useRef<number | undefined>(undefined);
  const disconnectedRef = useRef(false);
  if (data && cursorRef.current === undefined) {
    cursorRef.current = data.cursor;
  }

  useEffect(() => {
    if (!ready) return;
    const cursor = cursorRef.current ?? 0;
    const stream = new EventSource("/api/v1/events?cursor=" + cursor);
    let flush: number | undefined;
    const pending: ServerEvent[] = [];

    const flushPending = () => {
      flush = undefined;
      if (!pending.length) return;
      const batch = pending.splice(0, pending.length);
      void refresh(invalidationKeys(batch));
    };

    const enqueue = (event: ServerEvent) => {
      if (typeof event.id === "number" && event.id > (cursorRef.current ?? 0)) {
        cursorRef.current = event.id;
      }
      pending.push(event);
      if (flush === undefined) {
        flush = window.setTimeout(flushPending, 50);
      }
    };

    stream.onopen = () => {
      connect(true);
      if (disconnectedRef.current) {
        disconnectedRef.current = false;
        void refresh(invalidationKeys([{ type: "refresh" }]));
      }
    };
    stream.onerror = () => {
      disconnectedRef.current = true;
      connect(false);
    };
    stream.addEventListener("changes", (event) => {
      try {
        enqueue(JSON.parse((event as MessageEvent).data) as ServerEvent);
      } catch {
        enqueue({ type: "refresh" });
      }
    });
    const deltaTimers = new Map<string, number>();
    const scheduleDeltaReconcile = (conversationId: string) => {
      if (deltaTimers.has(conversationId)) return;
      deltaTimers.set(
        conversationId,
        window.setTimeout(() => {
          deltaTimers.delete(conversationId);
          void query.invalidateQueries(
            { queryKey: queryKeys.messages(conversationId) },
            { cancelRefetch: false },
          );
        }, 250),
      );
    };

    stream.addEventListener("delta", (event) => {
      try {
        const row = JSON.parse((event as MessageEvent).data) as DeltaEvent;
        const queryKey = queryKeys.messages(row.conversationId);
        const pages = query.getQueryData<FeedPages>(queryKey);
        const head = pages?.pages[0];
        if (!pages || !head) return;
        const next = applyDelta(head, row);
        if (!next) {
          scheduleDeltaReconcile(row.conversationId);
          return;
        }
        if (next !== head)
          query.setQueryData<FeedPages>(queryKey, (current) =>
            updateLatestFeed(current, () => next),
          );
      } catch {
        // Ignore malformed deltas; the next message event reconciles the feed.
      }
    });
    return () => {
      clearTimeout(flush);
      for (const timer of deltaTimers.values()) clearTimeout(timer);
      deltaTimers.clear();
      stream.close();
    };
  }, [ready, connect]);
}
