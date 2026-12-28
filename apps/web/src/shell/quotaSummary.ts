import type {
  QuotaAccount,
  QuotaWindow,
} from "../../../../packages/contracts/quotas.ts";

export interface QuotaWindowSummary {
  left: number;
  window: QuotaWindow;
}

export function windowRemainingPercent(window: QuotaWindow): number {
  return Math.max(0, Math.min(100, Math.round(100 - window.used)));
}

export function windowDurationHours(name: string): number {
  const base = name.split(" · ")[0]?.trim() ?? name.trim();
  const hours = /^(\d+(?:\.\d+)?)\s*(?:h|hr|hrs|hour|hours)$/i.exec(base);
  if (hours) return Number(hours[1]);
  if (/five\s*hour/i.test(base)) return 5;
  const days = /^(\d+(?:\.\d+)?)\s*(?:d|day|days)$/i.exec(base);
  if (days) return Number(days[1]) * 24;
  if (/\bdaily\b/i.test(base)) return 24;
  if (/\bweekly\b/i.test(base)) return 7 * 24;
  if (/\bmonthly\b/i.test(base)) return 30 * 24;
  return Number.POSITIVE_INFINITY;
}

function compareByWindowPriority(
  a: QuotaWindowSummary,
  b: QuotaWindowSummary,
): number {
  const durationDiff =
    windowDurationHours(a.window.name) - windowDurationHours(b.window.name);
  if (durationDiff !== 0) return durationDiff;
  return a.left - b.left;
}

function compareWithinGroup(
  a: QuotaWindowSummary,
  b: QuotaWindowSummary,
): number {
  const aExhausted = a.left === 0 ? 0 : 1;
  const bExhausted = b.left === 0 ? 0 : 1;
  if (aExhausted !== bExhausted) return aExhausted - bExhausted;
  return compareByWindowPriority(a, b);
}

export function orderQuotaWindows(windows: QuotaWindow[]): QuotaWindow[] {
  const groupOrder = new Map<string, number>();
  windows.forEach((w, i) => {
    const key = w.group ?? "";
    if (!groupOrder.has(key)) groupOrder.set(key, i);
  });
  return [...windows].sort((a, b) => {
    const groupDiff =
      (groupOrder.get(a.group ?? "") ?? 0) -
      (groupOrder.get(b.group ?? "") ?? 0);
    if (groupDiff !== 0) return groupDiff;
    return windowDurationHours(a.name) - windowDurationHours(b.name);
  });
}

export function accountSummary(
  account: QuotaAccount,
): QuotaWindowSummary | null {
  const hasGeneralWindow = account.windows.some(
    (w) => !w.name.includes(" · "),
  );
  const byGroup = new Map<string, QuotaWindowSummary>();
  for (const w of account.windows) {
    if (w.name.includes(" · ") && hasGeneralWindow) continue;
    const candidate: QuotaWindowSummary = {
      left: windowRemainingPercent(w),
      window: w,
    };
    const key = w.group ?? "";
    const existing = byGroup.get(key);
    if (!existing || compareWithinGroup(candidate, existing) < 0) {
      byGroup.set(key, candidate);
    }
  }
  let best: QuotaWindowSummary | null = null;
  for (const item of byGroup.values()) {
    if (!best || compareByWindowPriority(item, best) < 0) {
      best = item;
    }
  }
  return best;
}

export function primaryQuotaSummary(
  accounts: QuotaAccount[],
): QuotaWindowSummary | null {
  let best: QuotaWindowSummary | null = null;
  for (const account of accounts) {
    const summary = accountSummary(account);
    if (!summary) continue;
    if (!best || compareByWindowPriority(summary, best) < 0) {
      best = summary;
    }
  }
  return best;
}
