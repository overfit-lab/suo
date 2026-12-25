import { useState } from "react";
import { Minimize2 } from "lucide-react";
import type { ContextUsage } from "../../../../packages/context/usage";
import { action, flash, query } from "../api/api";
import { queryKeys } from "../api/queryKeys";
import { Button } from "../components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "../components/ui/popover";

const EMPTY_USAGE: ContextUsage = {
  used: null,
  window: null,
  remaining: null,
  ratio: null,
  cacheHitRate: null,
  cacheRead: 0,
  cacheTotal: 0,
  source: "unknown",
  external: false,
  messages: 0,
  canCompact: false,
  sections: [],
};

const RADIUS = 8.5;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

function formatTokens(value: number | null) {
  if (value === null) return "—";
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 10_000) return `${(value / 1_000).toFixed(1)}K`;
  return value.toLocaleString("en-US");
}

function toneFor(ratio: number | null) {
  if (ratio === null) return "normal";
  if (ratio >= 0.85) return "danger";
  if (ratio >= 0.7) return "warn";
  return "normal";
}

export function ContextMeter({
  chatId,
  usage,
  disabled,
}: {
  chatId: string;
  usage?: ContextUsage;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [compacting, setCompacting] = useState(false);
  const current = usage ?? EMPTY_USAGE;
  const ratio = current.ratio ?? 0;
  const percent =
    current.ratio !== null ? Math.round(current.ratio * 100) : null;
  const cachePercent =
    current.cacheHitRate !== null
      ? Math.round(current.cacheHitRate * 100)
      : null;
  const dashOffset = CIRCUMFERENCE * (1 - ratio);
  const tone = toneFor(current.ratio);
  const pending = current.compaction === "queued";
  const running = compacting || current.compaction === "running";
  const canCompact =
    chatId !== "new" && !disabled && !pending && !running && current.canCompact;

  const label = percent !== null ? `上下文用量 ${percent}%` : "上下文用量";
  const cacheSummary =
    cachePercent !== null ? ` · 缓存命中 ${cachePercent}%` : "";
  const tooltip =
    percent !== null
      ? `上下文用量 ${percent}%（已用 ${formatTokens(current.used)} / ${formatTokens(current.window)}）${cacheSummary}`
      : current.window !== null
        ? `上下文上限 ${formatTokens(current.window)} tokens${cacheSummary}`
        : "上下文用量（发送消息后由当前助手上报）";

  async function compact() {
    if (!canCompact) return;
    setCompacting(true);
    try {
      const result = await action<{ message?: string }>(
        chatId,
        "conversation.compact",
        {},
      );
      await query.invalidateQueries({ queryKey: queryKeys.messages(chatId) });
      flash(result?.message || "上下文已压缩");
      setOpen(false);
    } finally {
      setCompacting(false);
    }
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="context-meter-trigger"
          data-suo-slot="context-meter"
          data-tone={tone}
          aria-label={label}
          title={tooltip}
        >
          <svg viewBox="0 0 24 24" className="context-ring" aria-hidden="true">
            <circle className="context-ring-track" cx="12" cy="12" r={RADIUS} />
            <circle
              className="context-ring-fill"
              cx="12"
              cy="12"
              r={RADIUS}
              strokeDasharray={CIRCUMFERENCE}
              strokeDashoffset={dashOffset}
            />
          </svg>
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        side="top"
        sideOffset={8}
        className="context-popover"
        data-suo-slot="context-popover"
        data-tone={tone}
      >
        <div className="context-popover-header">
          <span>上下文用量</span>
          <strong className="context-popover-percent">
            {percent !== null ? `${percent}%` : "—"}
          </strong>
        </div>
        <div className="context-popover-bar" aria-hidden="true">
          <span style={{ width: `${Math.min(100, percent ?? 0)}%` }} />
        </div>
        <dl className="context-popover-stats">
          <div>
            <dt>已用上下文</dt>
            <dd>
              {current.used !== null
                ? `${formatTokens(current.used)} tokens`
                : "等待上报"}
            </dd>
          </div>
          <div>
            <dt>剩余可用</dt>
            <dd>
              {current.remaining !== null
                ? `${formatTokens(current.remaining)} tokens`
                : "—"}
            </dd>
          </div>
          <div>
            <dt>窗口上限</dt>
            <dd>
              {current.window !== null
                ? `${formatTokens(current.window)} tokens`
                : "由助手提供"}
            </dd>
          </div>
          <div>
            <dt>缓存命中率</dt>
            <dd
              title={
                cachePercent !== null
                  ? `缓存读取 ${formatTokens(current.cacheRead)} / 总输入 ${formatTokens(current.cacheTotal)} tokens`
                  : undefined
              }
            >
              {cachePercent !== null ? `${cachePercent}%` : "—"}
            </dd>
          </div>
        </dl>
        <p className="context-popover-meta">
          {current.source === "unknown"
            ? "发送消息后将显示当前助手上报的真实上下文占用"
            : current.messages > 0
              ? `近期记录 ${current.messages} 条`
              : "当前暂无上下文消息"}
        </p>
        {current.compaction === "failed" && (
          <p role="alert">压缩失败，可以重试</p>
        )}
        {current.compaction === "unknown" && (
          <p role="status">上次压缩结果待确认</p>
        )}
        {current.canCompact && (
          <Button
            type="button"
            size="sm"
            variant="secondary"
            className="context-compact-btn"
            disabled={!canCompact}
            onClick={() => void compact()}
          >
            <Minimize2 />
            {running ? "正在压缩…" : pending ? "等待压缩…" : "压缩上下文"}
          </Button>
        )}
      </PopoverContent>
    </Popover>
  );
}
