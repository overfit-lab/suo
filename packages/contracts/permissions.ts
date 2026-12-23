export const commandWarning =
  "命令以你的系统账户运行，可访问项目外的文件和网络。";
export const permissions = [
  {
    value: "plan",
    name: "Plan",
    description: "只查询信息和制定计划。",
  },
  {
    value: "ask",
    name: "Ask",
    description: "自动读取，修改或对外操作前询问。",
  },
  {
    value: "auto",
    name: "Auto",
    description:
      "自动执行本地操作和私人工作区清理。删除项目文件、外发、发布和访问凭据前先询问。",
  },
  {
    value: "full",
    name: "Full Access",
    description: "自动执行已授权范围内的操作，包括删除、外发和访问凭据。",
  },
] as const;
export type PermissionMode = (typeof permissions)[number]["value"];
export const defaultPermission: PermissionMode = "auto";
export const permissionControl = {
  currentValue: defaultPermission,
  options: [...permissions],
};
export const permissionValues: readonly string[] = permissions.map(
  ({ value }) => value,
);
export function isReadOnly(mode?: string | null) {
  return mode === "plan";
}
export function permissionNotice(mode: string) {
  const selected = permissions.find(({ value }) => mode === value);
  if (!selected || !["auto", "full"].includes(mode)) return;
  return `从下一轮起，此聊天和它新委派的任务将使用 ${selected.name}。${selected.description}${commandWarning}访问新目录仍需你批准。`;
}
