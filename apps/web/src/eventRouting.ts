export type ServerEvent = {
  id?: number;
  type?: string;
  conversationId?: string;
  ref?: string;
};

export const ALL_QUERY_KEYS: readonly (readonly unknown[])[] = [
  ["shell"],
  ["messages"],
  ["work"],
  ["calendar"],
  ["library"],
  ["automation"],
  ["inbox"],
  ["inbox-popover"],
  ["bot-tree"],
  ["tree-history"],
  ["memory"],
  ["memory-index"],
  ["learning"],
  ["feeds"],
  ["email"],
  ["web-settings"],
  ["taskActivity"],
];

function keysForEvent(event: ServerEvent): readonly (readonly unknown[])[] {
  const type = event.type ?? "";
  if (type === "refresh") return ALL_QUERY_KEYS;
  const dot = type.indexOf(".");
  const kind = dot === -1 ? type : type.slice(0, dot);
  const conversationId = event.conversationId || "";
  const messageKey: readonly unknown[] = conversationId
    ? ["messages", conversationId]
    : ["messages"];

  if (type === "run.settled") {
    return [["shell"], messageKey, ["taskActivity"]];
  }
  switch (kind) {
    case "message":
      return [messageKey];
    case "operation":
    case "native_step":
    case "run":
      return [messageKey, ["taskActivity"]];
    case "conversation":
      return [["shell"]];
    case "approval":
    case "inbox":
      return [["shell"], ["inbox"], ["inbox-popover"]];
    case "task":
      return [["work"], ["shell"], ["taskActivity"]];
    case "attempt":
    case "commitment":
    case "intention":
      return [["work"]];
    case "schedule":
    case "occurrence":
      return [["calendar"]];
    case "file":
    case "snapshot":
    case "norm":
      return [["library"]];
    case "project":
    case "check":
    case "preferences":
    case "provider":
    case "key":
      return [["shell"]];
    case "rule":
    case "execution":
      return [["automation"], ["bot-tree"], ["tree-history"]];
    case "skill":
    case "skillTest":
    case "skillRun":
      return [["automation"], ["learning"]];
    case "connector":
      return [["automation"]];
    case "memory":
      return [["memory"], ["memory-index"], ["library"]];
    case "feed":
      return [["feeds"]];
    case "email":
      return [["email"]];
    case "search":
      return [["web-settings"]];
    default:
      return [["shell"]];
  }
}

export function invalidationKeys(
  events: ServerEvent[],
): readonly (readonly unknown[])[] {
  const seen = new Set<string>();
  const result: (readonly unknown[])[] = [];
  for (const event of events) {
    for (const key of keysForEvent(event)) {
      const id = JSON.stringify(key);
      if (seen.has(id)) continue;
      seen.add(id);
      result.push(key);
    }
  }
  return result;
}
