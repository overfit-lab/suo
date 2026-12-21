import { z } from "zod";
import { commandWarning } from "./permissions.ts";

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

export const directoryPermission = {
  title: "请求访问项目目录",
  once: "仅本次允许",
  bind: "允许并绑定项目",
  deny: "拒绝",
  note: (access: string) =>
    "助手会读取相关文本。" +
    (access === "read" ? "" : "修改文件和运行命令遵循当前聊天的权限模式。") +
    (access === "shell" ? commandWarning : ""),
  binding: "连接后，可以在这个项目新建聊天。",
};

export function directoryFields({
  workspace,
  args,
}: {
  workspace: { access: string; task: boolean; reason: string };
  args: { title?: string; access?: { web?: boolean } };
}) {
  const fields: [string, string][] = [];
  if (workspace.task && args.title) fields.push(["任务", args.title]);
  fields.push(
    ["用途", workspace.reason],
    [
      "权限",
      `${workspaceLevels[workspace.access]} · ${workspace.task ? "本次子任务" : "本轮对话"}`,
    ],
  );
  if (workspace.task && args.access?.web) fields.push(["联网查阅", "允许"]);
  return fields;
}

export function directorySummary(
  details: Parameters<typeof directoryFields>[0] & { directory?: string },
) {
  const fields = directoryFields(details);
  if (details.directory) fields.unshift(["目录", details.directory]);
  return [
    ...fields.map(([label, value]) => `${label} · ${JSON.stringify(value)}`),
    directoryPermission.note(details.workspace.access),
  ].join("\n");
}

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

export const sensitivePath =
  /^(?:\.|id_(?:rsa|ed25519|ecdsa)(?:\.|$)|credentials(?:\.|$)|secrets?(?:\.|$))|\.(?:key|pem|pfx|p12|kdbx|env)$/i;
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
