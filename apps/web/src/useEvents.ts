import { useEffect, useRef } from "react";
import { query, refresh, type ShellSnapshot } from "./api";
import { invalidationKeys, type ServerEvent } from "./eventRouting";
import { applyDelta, type Feed } from "./messaging";

interface DeltaEvent {
  conversationId: string;
  id: string;
  delta: string;
}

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
      refresh(invalidationKeys(batch));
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
        refresh(invalidationKeys([{ type: "refresh" }]));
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
    stream.addEventListener("delta", (event) => {
      const row = JSON.parse((event as MessageEvent).data) as DeltaEvent;
      query.setQueryData<Feed>(["messages", row.conversationId], (feed) =>
        applyDelta(feed, row),
      );
    });
    return () => {
      clearTimeout(flush);
      stream.close();
    };
  }, [ready, connect]);
}
