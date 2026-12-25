import { useLayoutEffect, useState, type RefObject } from "react";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "../components/ui/tooltip";
import { Button } from "../components/ui/button";
import type { Message } from "../api/api";
import { activeTimelineIndex } from "../chat/timelineIndex";

const limit = 22;

export function Timeline({
  messages,
  log,
  follow,
}: {
  messages: Message[];
  log: RefObject<HTMLDivElement | null>;
  follow: { current: boolean };
}) {
  const rows = messages.filter((row) => row.role === "user").slice(-limit);
  const rowKey = rows.map((row) => row.id).join(",");
  const [active, setActive] = useState(rows.length - 1);

  useLayoutEffect(() => {
    const el = log.current;
    if (!el || rows.length < 2) return;
    let frame = 0;
    const update = () => {
      frame = 0;
      const viewport = el.getBoundingClientRect();
      const positions = rows.map((row) => {
        const node = document.getElementById("msg-" + row.id);
        if (!node) return { top: Infinity, bottom: Infinity };
        const rect = node.getBoundingClientRect();
        return { top: rect.top, bottom: rect.bottom };
      });
      setActive(
        activeTimelineIndex(positions, {
          top: viewport.top,
          bottom: viewport.bottom,
          atTop: el.scrollTop <= 1,
          atBottom:
            el.scrollHeight - el.scrollTop - el.clientHeight <= 2,
        }),
      );
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    el.addEventListener("scroll", schedule, { passive: true });
    const observer = new ResizeObserver(schedule);
    observer.observe(el);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      el.removeEventListener("scroll", schedule);
      observer.disconnect();
    };
  }, [rowKey, log]);

  if (rows.length <= 1) return null;
  return (
    <nav className="timeline" aria-label="跳到消息">
      {rows.map((row, index) => (
        <Tooltip key={row.id}>
          <TooltipTrigger asChild>
            <Button
              variant="plain"
              size="plain"
              aria-label={"跳到 " + (row.text.slice(0, 36) || "附件")}
              aria-current={index === active ? "true" : undefined}
              onClick={() => {
                follow.current = false;
                setActive(index);
                document.getElementById("msg-" + row.id)?.scrollIntoView({
                  block: "center",
                  behavior: "smooth",
                });
              }}
            >
              <span />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="right" className="max-w-64">
            {row.text.slice(0, 80) || "附件"}
          </TooltipContent>
        </Tooltip>
      ))}
    </nav>
  );
}
