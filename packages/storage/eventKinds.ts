/**
 * Single source of truth separating persistent internal state from public
 * domain events broadcast through the durable `events` log and SSE stream.
 */
export const internalItemKinds: ReadonlySet<string> = new Set([
  "admission",
  "conversationBinding",
  "decision",
  "delivery",
  "emailConfig",
  "emailCursor",
  "feedSeen",
  "fileChange",
  "hostKey",
  "learningState",
  "memoryUse",
  "qqDelivery",
  "qqLimiter",
  "qqReply",
  "qqSent",
  "ruleCooldown",
  "ruleVersion",
  "runtimeSession",
  "sleep",
  "treeCooldown",
  "treeTrace",
]);

export function emitsDomainEvent(kind: string): boolean {
  return !internalItemKinds.has(kind);
}
