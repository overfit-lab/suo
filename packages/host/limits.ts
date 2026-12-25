// File and process limits shared by local and SSH hosts.
// Keep packages/host/agent.py constants in sync with this module.
export const HOST_LIMITS = {
  fileBytes: 2_000_000,
  outputBytes: 8_000_000,
  outputTailBytes: 65_536,
} as const;
