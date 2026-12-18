import { useEffect } from "react";
import { query, refresh, type Snapshot } from "./api";
export function useEvents(
  data: Snapshot | undefined,
  connect: (online: boolean) => void,
  refetch: () => unknown,
) {
  const ready = !!data;
  useEffect(() => {
    if (!ready) return;
    const stream = new EventSource("/api/v1/events?cursor=" + data.cursor);
    let timer: number | undefined;
    stream.onopen = () => {
      connect(true);
      refresh();
    };
    stream.onerror = () => {
      connect(false);
      void refetch();
    };
    stream.addEventListener("changes", () => {
      if (!timer)
        timer = window.setTimeout(() => {
          timer = undefined;
          refresh();
        }, 70);
    });
    stream.addEventListener("delta", (event) => {
      const row = JSON.parse(event.data);
      query.setQueryData(["messages", row.chat], (old: any) =>
        old
          ? {
              ...old,
              live: {
                ...(old.live?.id === row.id ? old.live : {}),
                ...row,
                text:
                  (old.live?.id === row.id ? old.live.text : "") + row.delta,
              },
            }
          : old,
      );
    });
    return () => {
      clearTimeout(timer);
      stream.close();
    };
  }, [ready]);
}
