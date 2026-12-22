import { z } from "zod";

export const workspaceAccess = z.enum(["read", "write", "shell"]);
export type WorkspaceAccess = z.infer<typeof workspaceAccess>;
export type WorkspaceGrant = WorkspaceAccess | "none";

export const capabilityRequest = z
  .object({
    workspace: workspaceAccess
      .or(z.literal("none"))
      .default("none")
      .describe("Filesystem and shell capability inside the task workspace"),
    web: z.boolean().default(false).describe("Allow web access"),
    mcp: z
      .array(z.string().min(1).max(120))
      .default([])
      .describe("Connector IDs available to the task"),
    spawnSubagents: z
      .boolean()
      .default(false)
      .describe("Allow in-turn subagents under this task"),
  })
  .strict();
export type CapabilityRequest = z.infer<typeof capabilityRequest>;

export type Capability = CapabilityRequest & {
  openConversations: boolean;
  createTasks: boolean;
  writeIdentity: boolean;
};

export type AgentRole = "primary" | "subagent" | "worker";

export type Authority = "owner" | "own" | "other";

export function primaryCapability(
  request: Partial<CapabilityRequest> = {},
): Capability {
  const parsed = capabilityRequest.parse(request);
  return {
    ...parsed,
    spawnSubagents: true,
    openConversations: true,
    createTasks: true,
    writeIdentity: true,
  };
}

export function subagentCapability(parent: Capability): Capability {
  return {
    ...parent,
    openConversations: false,
    createTasks: false,
    writeIdentity: false,
  };
}

export function workerCapability(
  parent: Capability,
  request: CapabilityRequest,
): Capability {
  const rank = { none: 0, read: 1, write: 2, shell: 3 } as const;
  const workspace =
    rank[request.workspace] < rank[parent.workspace]
      ? request.workspace
      : request.workspace === "none"
        ? "none"
        : parent.workspace;
  const allowedMcp = new Set(parent.mcp);
  return {
    workspace,
    web: request.web && parent.web,
    mcp: request.mcp.filter((id) => allowedMcp.has(id)),
    spawnSubagents: request.spawnSubagents && parent.spawnSubagents,
    openConversations: false,
    createTasks: false,
    writeIdentity: false,
  };
}
