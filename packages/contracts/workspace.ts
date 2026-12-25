import { z } from "zod";

export const workspaceDirectory = z
  .string()
  .trim()
  .min(1)
  .max(4096)
  .describe("Absolute or ~/ path");

export const userInstructionFiles = [
  "AGENTS.override.md",
  "AGENTS.md",
] as const;

export const workspaceLevels: Record<string, string> = {
  none: "不共享",
  read: "只读",
  write: "修改文件",
  shell: "修改文件和运行命令",
};

export const sshTargetSchema = z
  .object({
    target: z.string().trim().min(1).max(253),
    port: z.number().int().min(1).max(65535).default(22),
    user: z.string().trim().min(1).max(64).optional(),
    folder: workspaceDirectory,
  })
  .strict();
export type SshTarget = z.infer<typeof sshTargetSchema>;

export function sshNamespace(ssh: Pick<SshTarget, "target" | "port" | "user">) {
  return `ssh:${ssh.user || ""}@${ssh.target}:${ssh.port}`;
}

export function sshLabel(
  ssh: Pick<SshTarget, "target" | "port" | "user" | "folder">,
) {
  return `${ssh.user ? ssh.user + "@" : ""}${ssh.target}:${ssh.folder}`;
}

// Keep packages/host/agent.py INVALID identical.
export const invalidPathCharacters =
  /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/;

export const rewindNotice =
  "已记录的本机文件修改会一并回退，外部操作和已保存的记忆会保留。";
export const ignoredFolders = [
  ".git",
  ".npm",
  "node_modules",
  "__pycache__",
  "dist",
  "target",
  ".venv",
  ".cache",
  "coverage",
];

export type GitView = { common: string; worktree: string };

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
