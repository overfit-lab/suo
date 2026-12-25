import { primaryCapability, type Capability } from "../contracts/capability.ts";
import type { RunContext } from "../contracts/run.ts";
import { defaultPermission, type PermissionMode } from "../contracts/permissions.ts";
import { isUserSource, type Message } from "../contracts/index.ts";
import { sourceAuthority } from "../policy/authority.ts";
import type { TaskHost } from "./types.ts";

function enabledConnectors(work: TaskHost) {
  return work.s
    .all("connector")
    .filter((connector) => connector.enabled)
    .map((connector) => connector.id);
}

export function primaryCapabilityFor(
  work: TaskHost,
  authority: "owner" | "own" | "other",
  workspace: boolean,
): Capability {
  if (authority === "owner")
    return primaryCapability({
      workspace: workspace ? "shell" : "none",
      web: true,
      mcp: enabledConnectors(work),
      spawnSubagents: true,
    });
  if (authority === "own")
    return {
      workspace: workspace ? "shell" : "none",
      web: false,
      mcp: [],
      spawnSubagents: false,
      openConversations: false,
      createTasks: false,
      writeIdentity: false,
    };
  return {
    workspace: workspace ? "read" : "none",
    web: false,
    mcp: [],
    spawnSubagents: false,
    openConversations: false,
    createTasks: false,
    writeIdentity: false,
  };
}

export function primaryRunContext(
  work: TaskHost,
  conversationId: string,
  options: {
    runId: string;
    message?: Message;
    source?: string;
    mode?: PermissionMode;
  },
): RunContext {
  const conversation = work.s.need(conversationId, "conversation");
  const workspace = conversation.workspaceId
    ? work.workspaces.get(String(conversation.workspaceId))
    : undefined;
  const message = options.message;
  const source = message?.source ?? options.source;
  const shared = conversation.visibility === "shared";
  const authority = shared
    ? "other"
    : message
      ? sourceAuthority(work.s, conversationId, message.id)
      : options.source && !isUserSource(options.source)
        ? "own"
        : "owner";
  const mode = options.mode ?? conversation.permission ?? defaultPermission;
  return {
    runId: options.runId,
    role: "primary",
    conversationId,
    messageId: message?.id,
    projectId: conversation.projectId ?? null,
    workspace,
    authority,
    mode,
    capability: primaryCapabilityFor(work, authority, !!workspace),
    shared,
    source,
  };
}
