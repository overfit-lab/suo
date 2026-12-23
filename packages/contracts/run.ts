import type { Capability, AgentRole, Authority } from "./capability.ts";
import type { PermissionMode } from "./permissions.ts";
import type { WorkspaceRef } from "../workspaces/types.ts";
import type { Effect } from "./effects.ts";

export interface RunContext {
  runId: string;
  role: AgentRole;
  conversationId?: string;
  messageId?: string;
  taskId?: string;
  attemptId?: string;
  parentRunId?: string;
  projectId: string | null;
  workspace?: WorkspaceRef;
  authority: Authority;
  mode: PermissionMode;
  capability: Capability;
  shared: boolean;
  source?: string;
}

export type PolicyTargetKind = "path" | "host" | "recipient" | "account" | "other";

export interface PolicyTarget {
  kind: PolicyTargetKind;
  value: string;
  effect?: Effect;
  cleanup?: boolean;
}

export interface ActionIntent {
  tool: string;
  verb: string;
  effect: Effect;
  targets: PolicyTarget[];
  directory?: string;
  namespace?: string;
  command?: string;
  programs?: string[];
  external?: boolean;
  approval?: string;
  confirm?: boolean;
}

export type PolicyRoute =
  | { type: "open_work"; projectId: string }
  | { type: "project_conversation"; projectId: string };

export type PolicyDecision =
  | { verdict: "allow" }
  | { verdict: "ask"; title: string }
  | {
      verdict: "deny";
      code: string;
      message: string;
      route?: PolicyRoute;
    };
