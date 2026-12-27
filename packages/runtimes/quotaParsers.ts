import type { QuotaAccount, QuotaWindow } from "../contracts/quotas.ts";

const OPENCODE_GO_BASE_URL = "https://opencode.ai/inference/go/v1";
const LEGACY_OPENCODE_BASES = new Set([
  "https://opencode.ai/zen/go/v1",
  "https://opencode.ai/zen/v1",
  "https://opencode.ai/inference/v1",
]);

const FORGET_AFTER_MS = 7 * 24 * 60 * 60_000;

function clampPct(value: number): number {
  return Math.max(0, Math.min(100, Number.isFinite(value) ? value : 0));
}

function asObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function windowNameFromMinutes(minutes: number, slot: string): string {
  if (minutes >= 4 * 60 && minutes <= 6 * 60) return "5 hours";
  if (minutes >= 6 * 24 * 60 && minutes <= 8 * 24 * 60) return "7 days";
  if (minutes >= 28 * 24 * 60 && minutes <= 31 * 24 * 60) return "Monthly";
  if (minutes > 0 && minutes < 24 * 60) return `${Math.round(minutes / 60)} hours`;
  if (minutes > 0) return `${Math.round(minutes / (24 * 60))} days`;
  return slot === "primary" ? "5 hours" : "7 days";
}

export function resolveOpenCodeGoBase(baseUrl?: string | null): string {
  const cleaned = (baseUrl ?? "").trim().replace(/\/+$/, "");
  if (!cleaned || LEGACY_OPENCODE_BASES.has(cleaned)) return OPENCODE_GO_BASE_URL;
  return cleaned;
}

export function parseOpenCodeGoUsage(
  payload: unknown,
  name = "OpenCode Go",
): QuotaAccount | null {
  const root = asObject(payload);
  const usage = asObject(root?.usage);
  if (!usage) return null;
  const meters: [string, string][] = [
    ["rolling", "5 hours"],
    ["weekly", "Weekly"],
    ["monthly", "Monthly"],
  ];
  const windows: QuotaWindow[] = [];
  for (const [field, label] of meters) {
    const entry = asObject(usage[field]);
    if (!entry || typeof entry.percent !== "number") continue;
    const resetsAt =
      typeof entry.resetsAt === "string" && entry.resetsAt
        ? entry.resetsAt
        : undefined;
    windows.push({
      name: label,
      used: clampPct(entry.percent),
      ...(resetsAt ? { resetsAt } : {}),
    });
  }
  if (!windows.length) return null;
  return {
    id: "opencode-go",
    provider: "opencode-go",
    name,
    windows,
  };
}

export function parseCodexSessionTail(
  headText: string,
  tailText: string,
): { account: QuotaAccount; atMs: number } | null {
  const providerMatch = /"model_provider"\s*:\s*"([^"]*)"/.exec(headText);
  if (providerMatch && providerMatch[1] !== "openai") return null;

  const lines = tailText.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (!line.includes('"rate_limits"')) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    const row = asObject(parsed);
    const payload = asObject(row?.payload);
    const rl = asObject(payload?.rate_limits);
    if (!rl) continue;
    if (
      typeof rl.limit_id === "string" &&
      rl.limit_id &&
      rl.limit_id !== "codex"
    ) {
      continue;
    }
    const windows: QuotaWindow[] = [];
    for (const slot of ["primary", "secondary"] as const) {
      const w = asObject(rl[slot]);
      if (!w || typeof w.used_percent !== "number") continue;
      const mins = typeof w.window_minutes === "number" ? w.window_minutes : 0;
      const resetsRaw = typeof w.resets_at === "number" ? w.resets_at : 0;
      const resetsAt =
        resetsRaw > 0 ? new Date(resetsRaw * 1000).toISOString() : undefined;
      windows.push({
        name: windowNameFromMinutes(mins, slot),
        used: clampPct(w.used_percent),
        ...(resetsAt ? { resetsAt } : {}),
      });
    }
    if (!windows.length) continue;
    const ts =
      typeof row?.timestamp === "string" ? Date.parse(row.timestamp) : NaN;
    const plan =
      typeof rl.plan_type === "string" && rl.plan_type
        ? rl.plan_type
        : undefined;
    return {
      account: {
        id: "codex",
        provider: "codex",
        name: "Codex",
        ...(plan ? { plan } : {}),
        windows,
      },
      atMs: Number.isFinite(ts) ? ts : 0,
    };
  }
  return null;
}

export function parseClaudeConfig(
  payload: unknown,
): { account: QuotaAccount; fetchedAtMs: number } | null {
  const conf = asObject(payload);
  if (!conf) return null;
  const cached = asObject(conf.cachedUsageUtilization);
  const fetchedAtMs =
    typeof cached?.fetchedAtMs === "number" ? cached.fetchedAtMs : 0;
  const utilization = asObject(cached?.utilization);
  if (!utilization || fetchedAtMs <= 0) return null;

  const keys: [string, string][] = [
    ["five_hour", "5 hours"],
    ["seven_day", "7 days"],
    ["seven_day_opus", "7 days · Opus"],
    ["seven_day_sonnet", "7 days · Sonnet"],
  ];
  const windows: QuotaWindow[] = [];
  for (const [key, label] of keys) {
    const w = asObject(utilization[key]);
    if (!w || typeof w.utilization !== "number") continue;
    const resetsAt =
      typeof w.resets_at === "string" && w.resets_at ? w.resets_at : undefined;
    windows.push({
      name: label,
      used: clampPct(w.utilization),
      ...(resetsAt ? { resetsAt } : {}),
    });
  }
  if (!windows.length) return null;
  const oauth = asObject(conf.oauthAccount);
  const email =
    typeof oauth?.emailAddress === "string" && oauth.emailAddress
      ? oauth.emailAddress
      : undefined;
  return {
    account: {
      id: "claude",
      provider: "claude",
      name: "Claude Code",
      ...(email ? { account: email } : {}),
      windows,
    },
    fetchedAtMs,
  };
}

export function parseAgyUsage(output: string): QuotaAccount | null {
  const windows: QuotaWindow[] = [];
  for (const line of output.split(/\r?\n/)) {
    const cols = line.split("\t").map((col) => col.trim());
    if (cols.length < 3 || !cols[0]) continue;
    const match = /^(\d+(?:\.\d+)?)\s*%$/.exec(cols[2]);
    if (!match) continue;
    const label = cols[1];
    const name = /five\s*hour|5\s*h/i.test(label)
      ? "5 hours"
      : /week/i.test(label)
        ? "Weekly"
        : label;
    const remaining = clampPct(Number(match[1]));
    const parsedReset = cols[3] ? Date.parse(cols[3]) : NaN;
    const resetsAt =
      Number.isFinite(parsedReset) && parsedReset > 0
        ? new Date(parsedReset).toISOString()
        : undefined;
    windows.push({
      name,
      group: cols[0],
      used: clampPct(100 - remaining),
      ...(resetsAt ? { resetsAt } : {}),
    });
  }
  if (!windows.length) return null;
  return {
    id: "agy",
    provider: "agy",
    name: "Antigravity",
    windows,
  };
}

/**
 * Adjusts windows whose reset timestamp has already passed: resets spent %
 * to 0 so expired limits show 100% remaining instead of staying stuck at 0%.
 */
export function applyResetWindows(
  account: QuotaAccount,
  nowMs: number,
): QuotaAccount | null {
  const asOfMs = account.asOf ? Date.parse(account.asOf) : NaN;
  const tooOld = Number.isFinite(asOfMs) && nowMs - asOfMs > FORGET_AFTER_MS;
  const windows: QuotaWindow[] = [];
  for (const w of account.windows) {
    const resetMs = w.resetsAt ? Date.parse(w.resetsAt) : NaN;
    if (!Number.isFinite(resetMs) || resetMs <= nowMs) {
      if (tooOld) continue;
      if (Number.isFinite(resetMs)) {
        windows.push({
          name: w.name,
          ...(w.group ? { group: w.group } : {}),
          used: 0,
        });
        continue;
      }
    }
    windows.push(w);
  }
  if (!windows.length) return null;
  return { ...account, windows };
}
