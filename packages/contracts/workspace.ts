import { commandWarning } from "./permissions.ts";

export const workspaceSettings = {
  directory: "workspace.directory",
  quota: "workspace.quotaMB",
  folder: "workspace",
  defaultQuotaMB: 1024,
  bytesPerMB: 1024 * 1024,
} as const;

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
  binding: "绑定后，主对话和关联聊天可持续查阅该目录，项目对话负责修改。",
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
