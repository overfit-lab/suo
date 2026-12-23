import { preferenceError } from "./settings.ts";

export const approvalScopes = ["once", "session", "project"] as const;
export type ApprovalScope = (typeof approvalScopes)[number];

export function approvalIsLive(expires: number | null, now = Date.now()) {
  return expires === null || expires > now;
}

export const approvalTtlMs = {
  native: 120_000,
  extended: 86_400_000,
} as const;

export function approvalExpiresAt(
  type: string,
  details?: unknown,
  minutes?: string,
  now = Date.now(),
): number | null {
  if (minutes && !preferenceError("approvalTimeoutMinutes", minutes))
    return Number(minutes) === 0 ? null : now + Number(minutes) * 60_000;
  const hostKey =
    !!details &&
    typeof details === "object" &&
    Object.hasOwn(details, "hostKey");
  return (
    now +
    (type === "native" && !hostKey
      ? approvalTtlMs.native
      : approvalTtlMs.extended)
  );
}
