import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Gauge, RefreshCw } from "lucide-react";
import type {
  QuotaAccount,
  QuotasResponse,
  QuotaWindow,
} from "../../../../packages/contracts/quotas.ts";
import { api } from "../api/api";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "../components/ui/popover";
import "./quotaGlance.css";

const QUOTA_QUERY_KEY = ["quotas"] as const;
const LOW_LEFT_PCT = 10;

function windowLabel(name: string): string {
  switch (name) {
    case "5 hours":
      return "5 小时";
    case "7 days":
      return "7 天";
    case "Weekly":
      return "本周";
    case "Monthly":
      return "本月";
    case "7 days · Opus":
      return "7 天 · Opus";
    case "7 days · Sonnet":
      return "7 天 · Sonnet";
    default:
      return name;
  }
}

function shortResetTime(iso: string | undefined, nowMs: number): string {
  if (!iso) return "";
  const target = Date.parse(iso);
  if (!Number.isFinite(target) || target <= nowMs) return "";
  const d = new Date(target);
  const hh = String(d.getHours()).padStart(2, "0");
  const mi = String(d.getMinutes()).padStart(2, "0");
  if (target - nowMs < 24 * 60 * 60_000) return `${hh}:${mi} 重置`;
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${mm}/${dd} 重置`;
}

function fullResetTime(iso: string | undefined, nowMs: number): string {
  if (!iso) return "";
  const target = Date.parse(iso);
  if (!Number.isFinite(target) || target <= nowMs) return "";
  const d = new Date(target);
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const mi = String(d.getMinutes()).padStart(2, "0");
  return `${mm}/${dd} ${hh}:${mi} 重置`;
}

function groupWindows(windows: QuotaWindow[]): QuotaWindow[] {
  const order = new Map<string, number>();
  windows.forEach((w, i) => {
    const key = w.group ?? "";
    if (!order.has(key)) order.set(key, i);
  });
  if (order.size < 2) return windows;
  return [...windows].sort(
    (a, b) => (order.get(a.group ?? "") ?? 0) - (order.get(b.group ?? "") ?? 0),
  );
}

function accountSummary(account: QuotaAccount): {
  left: number;
  window: QuotaWindow;
} | null {
  const byGroup = new Map<string, { left: number; window: QuotaWindow }>();
  for (const w of account.windows) {
    if (
      w.name.includes(" · ") &&
      account.windows.some((o) => !o.name.includes(" · "))
    ) {
      continue;
    }
    const left = Math.max(0, Math.min(100, Math.round(100 - w.used)));
    const key = w.group ?? "";
    const existing = byGroup.get(key);
    if (!existing || left < existing.left) {
      byGroup.set(key, { left, window: w });
    }
  }
  let best: { left: number; window: QuotaWindow } | null = null;
  for (const item of byGroup.values()) {
    if (!best || item.left > best.left) best = item;
  }
  return best;
}

function barTone(left: number): "ok" | "warn" | "low" {
  if (left <= LOW_LEFT_PCT) return "low";
  if (left <= 30) return "warn";
  return "ok";
}

export function QuotaGlance() {
  const [open, setOpen] = useState(false);
  const queryClient = useQueryClient();
  const { data } = useQuery({
    queryKey: QUOTA_QUERY_KEY,
    queryFn: () => api<QuotasResponse>("quotas"),
    refetchInterval: (query) => (query.state.data?.pending ? 3_000 : 60_000),
    staleTime: 30_000,
  });

  const refresh = useMutation({
    mutationFn: () => api<QuotasResponse>("quotas/refresh", {}, "POST"),
    onSuccess: (next) => {
      queryClient.setQueryData(QUOTA_QUERY_KEY, next);
    },
  });

  const accounts = data?.accounts ?? [];
  const nowMs = Date.now();

  let lowestLeft: number | null = null;
  const tipLines: string[] = [];
  for (const account of accounts) {
    const s = accountSummary(account);
    if (!s) continue;
    if (lowestLeft === null || s.left < lowestLeft) lowestLeft = s.left;
    const reset = shortResetTime(s.window.resetsAt, nowMs);
    tipLines.push(
      `${account.name} · ${windowLabel(s.window.name)} · 剩 ${s.left}%${reset ? ` · ${reset}` : ""}`,
    );
  }
  const low = lowestLeft !== null && lowestLeft <= LOW_LEFT_PCT;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className={
            "quota-trigger" +
            (lowestLeft !== null ? " has-pct" : "") +
            (low ? " is-low" : "")
          }
          aria-label="查看订阅用量"
          title={tipLines.length ? tipLines.join("\n") : "查看订阅用量"}
        >
          <Gauge aria-hidden="true" />
          {lowestLeft !== null && (
            <span className="quota-trigger-pct">{lowestLeft}%</span>
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent
        className="quota-popover"
        side="top"
        align="end"
        sideOffset={8}
      >
        <header className="quota-head">
          <span className="quota-head-title">剩余配额</span>
          <button
            type="button"
            className="quota-refresh"
            aria-label="刷新配额"
            title="刷新"
            disabled={refresh.isPending}
            onClick={() => refresh.mutate()}
          >
            <RefreshCw className={refresh.isPending ? "is-spinning" : ""} />
          </button>
        </header>
        {accounts.length === 0 ? (
          <p className="quota-empty">暂无可读取的订阅用量</p>
        ) : (
          <div className="quota-list">
            {accounts.map((account, idx) => {
              const subtitle = [account.account, account.plan]
                .filter(Boolean)
                .join(" · ");
              const ordered = groupWindows(account.windows);
              let currentGroup = "";
              return (
                <div key={account.id}>
                  {idx > 0 && <div className="quota-divider" />}
                  <section className="quota-account">
                    <div className="quota-account-head">
                      <span className="quota-account-name">{account.name}</span>
                      {subtitle && (
                        <span className="quota-account-sub" title={subtitle}>
                          {subtitle}
                        </span>
                      )}
                    </div>
                    {ordered.map((w, wIdx) => {
                      const showGroup = w.group && w.group !== currentGroup;
                      if (w.group) currentGroup = w.group;
                      const left = Math.max(
                        0,
                        Math.min(100, Math.round(100 - w.used)),
                      );
                      const reset = shortResetTime(w.resetsAt, nowMs);
                      const full = fullResetTime(w.resetsAt, nowMs);
                      const tone = barTone(left);
                      return (
                        <div key={`${w.group ?? ""}:${w.name}:${wIdx}`}>
                          {showGroup && (
                            <div
                              className={
                                "quota-group" + (wIdx > 0 ? " is-spaced" : "")
                              }
                            >
                              {w.group}
                            </div>
                          )}
                          <div className="quota-row">
                            <span
                              className="quota-row-label"
                              title={windowLabel(w.name)}
                            >
                              {windowLabel(w.name)}
                            </span>
                            <span className="quota-bar" aria-hidden="true">
                              <span
                                className={`quota-bar-fill is-${tone}`}
                                style={{ width: `${left}%` }}
                              />
                            </span>
                            <span
                              className={
                                "quota-row-pct" +
                                (left <= LOW_LEFT_PCT ? " is-low" : "")
                              }
                            >
                              {left}%
                            </span>
                            <span
                              className="quota-row-reset"
                              title={full || undefined}
                            >
                              {reset}
                            </span>
                          </div>
                        </div>
                      );
                    })}
                  </section>
                </div>
              );
            })}
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}
