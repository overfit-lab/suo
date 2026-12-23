// Single source for approval TTLs. policy/approvals.ts and host/ssh.ts read these.
export const approvalTtlMs = {
  native: 120_000,
  extended: 86_400_000,
} as const;

export function approvalExpiresAt(
  type: string,
  details?: unknown,
  now = Date.now(),
): number {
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
