// File and process limits shared by local and SSH hosts.
// Keep packages/host/agent.py constants in sync with this module.
export const HOST_LIMITS = {
  fileBytes: 2_000_000,
  outputBytes: 8_000_000,
  outputTailBytes: 65_536,
} as const;

export const SNAPSHOT_LIMITS = {
  fileBytes: 8 * 1024 * 1024,
  totalBase64Bytes: 90_000_000,
  files: 20_000,
} as const;
