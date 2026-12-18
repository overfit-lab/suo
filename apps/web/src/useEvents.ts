import { useEffect } from "react";
import { query, refresh, type Snapshot } from "./api";
import { applyDelta, type Feed } from "./messaging";

interface DeltaEvent {
  chat: string;
  id: string;
  delta: string;
}

export function useEvents(
  data: Snapshot | undefined,
  connect: (online: boolean) => void,
  refetch: () => unknown,
) {
  const ready = !!data;
  useEffect(() => {
    if (!data) return;
    const stream = new EventSource("/api/v1/events?cursor=" + data.cursor);
    let flush: number | undefined;
    const scheduleRefresh = () => {
      if (flush !== undefined) return;
      flush = window.setTimeout(() => {
        flush = undefined;
        refresh();
      }, 70);
    };
    stream.onopen = () => {
      connect(true);
      refresh();
    };
    stream.onerror = () => {
      connect(false);
      void refetch();
    };
    stream.addEventListener("changes", scheduleRefresh);
    stream.addEventListener("delta", (event) => {
      const row = JSON.parse((event as MessageEvent).data) as DeltaEvent;
      query.setQueryData<Feed>(["messages", row.chat], (feed) =>
        applyDelta(feed, row),
      );
    });
    return () => {
      clearTimeout(flush);
      stream.close();
    };
  }, [ready]);
}
