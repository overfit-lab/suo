import type { SshTarget } from "../contracts/workspace.ts";
import type { GitView } from "../host/sandbox.ts";

export type WorkspaceKind = "shared" | "worktree" | "copy" | "temp";

export type WorkspaceOwner =
  | { type: "project"; id: string }
  | { type: "conversation"; id: string }
  | { type: "task"; id: string }
  | { type: "run"; id: string };

export interface WorkspaceRef {
  id: string;
  kind: WorkspaceKind;
  projectId: string | null;
  root: string;
  identity: string;
  binding: string;
  namespace?: string;
  ssh?: SshTarget;
  isolated: boolean;
  owner: WorkspaceOwner;
  git?: GitView;
  branch?: string;
}

export interface Directory {
  directory: string;
  identity: string;
  namespace?: string;
}
