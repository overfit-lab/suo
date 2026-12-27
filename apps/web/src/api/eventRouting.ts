import type { ServerEvent } from "../../../../packages/contracts/events.ts";
import {
  ALL_QUERY_KEYS,
  keysForDomains,
  queryKeys,
  type QueryDomain,
} from "./queryKeys.ts";

export type { ServerEvent };

type Key = readonly unknown[];

const channelDomains = (text: string): QueryDomain[] => {
  const lower = text.toLowerCase();
  if (lower.includes("email")) return ["email"];
  if (lower.includes("weixin")) return ["weixin"];
  if (lower.includes("qq")) return ["qq"];
  return ["email", "qq", "weixin"];
};

function keysForEvent(event: ServerEvent): readonly Key[] {
  const type = event.type ?? "";
  if (type === "refresh") return ALL_QUERY_KEYS;
  const dot = type.indexOf(".");
  const kind = dot === -1 ? type : type.slice(0, dot);
  const conversationId = event.conversationId || "";
  const messageKey = conversationId
    ? queryKeys.messages(conversationId)
    : queryKeys.messages();
  const domains = (...names: QueryDomain[]) => keysForDomains(...names);

  if (type === "run.settled") {
    return [
      queryKeys.shell(),
      messageKey,
      ...domains("taskActivity"),
    ];
  }

  if (kind.startsWith("channels/")) {
    const subtype = kind.slice("channels/".length);
    return domains(...channelDomains(subtype));
  }

  switch (kind) {
    case "compaction":
    case "message":
      return [messageKey];
    case "operation":
    case "native_step":
    case "run":
      return [messageKey, ...domains("taskActivity")];
    case "conversation":
      return domains("shell");
    case "learningReport":
      return domains("learning");
    case "approval":
    case "inbox":
      return domains("shell", "inbox", "inboxPopover");
    case "task":
      return domains("work", "shell", "taskActivity");
    case "attempt":
    case "commitment":
    case "intention":
      return domains("work");
    case "schedule":
    case "occurrence":
      return domains("calendar");
    case "file":
    case "snapshot":
    case "norm":
    case "fileChange":
      return domains("library");
    case "project":
    case "check":
    case "workspace":
      return domains("shell");
    case "preferences":
    case "settings":
      return domains("shell", "email", "qq", "weixin");
    case "provider":
    case "modelProvider":
    case "key":
    case "agent":
      return domains("shell", "providers", "models", "agents", "options");
    case "rule":
    case "ruleVersion":
    case "tree":
    case "treeSettings":
      return domains(
        "automation",
        "botTree",
        "treeHistory",
        "treeCommits",
        "treeDiff",
      );
    case "execution":
      return domains("automation", "botTree", "treeHistory");
    case "skill":
    case "skillTest":
    case "skillRun":
      return domains(
        "automation",
        "learning",
        "skill",
        "skillEvidence",
      );
    case "connector":
      return domains("automation");
    case "memory":
      return domains("memory", "memoryIndex", "library", "shell");
    case "feed":
    case "feeds":
      return domains("feeds");
    case "email":
      return domains("email");
    case "qq":
      return domains("qq");
    case "weixin":
      return domains("weixin");
    case "channel":
    case "channels":
      return domains(
        ...channelDomains(type + " " + (event.ref || "")),
      );
    case "search":
      return domains("webSettings");
    case "profile":
      return domains("profile");
    case "usage":
      return domains("taskActivity");
    default:
      return [];
  }
}

export function invalidationKeys(
  events: ServerEvent[],
): readonly (readonly unknown[])[] {
  const seen = new Set<string>();
  const result: Key[] = [];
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
