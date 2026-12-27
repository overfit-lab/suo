export interface QuotaWindow {
  /** Human-readable window label, e.g. "5 hours", "7 days", "Weekly", "Monthly". */
  name: string;
  /** Optional model group (used by Antigravity, e.g. "Gemini Models"). */
  group?: string;
  /** Percentage already spent, 0–100. */
  used: number;
  /** ISO timestamp when this quota window resets. */
  resetsAt?: string;
}

export interface QuotaAccount {
  id: string;
  provider: string;
  name: string;
  account?: string;
  plan?: string;
  /** ISO timestamp when cached numbers were last read (set when stale). */
  asOf?: string;
  windows: QuotaWindow[];
}

export interface QuotasResponse {
  accounts: QuotaAccount[];
  pending?: boolean;
}
