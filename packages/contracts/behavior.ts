export const branchNames = {
  root: "根节点",
  safety: "权限审批",
  context_assembly: "上下文装配",
  dispatch: "消息分发",
  self_maintenance: "日常维护",
} as const;
export type Parent = keyof typeof branchNames;
export const phaseNames = {
  event: "事件触发",
  context: "准备对话",
  before_action: "操作前检查",
  after_action: "操作完成后",
} as const;
export type Phase = keyof typeof phaseNames;
export const defaultParent: Record<Phase, Exclude<Parent, "root">> = {
  event: "dispatch",
  context: "context_assembly",
  before_action: "safety",
  after_action: "self_maintenance",
};
export function parentsFor(phase: Phase): Parent[] {
  return [
    "root",
    defaultParent[phase],
    ...(phase === "event" ? ["self_maintenance" as const] : []),
  ];
}
export const branches = ["selector", "sequence", "parallel"];
export const modifiers = ["retry", "cooldown", "inverter", "force_success"];
const effects = ["remind", "wake", "skill", "nothing", "stop"];
export const actionsFor: Record<Phase, string[]> = {
  event: effects,
  context: ["inject"],
  before_action: ["ask", "stop", "nothing"],
  after_action: effects,
};

export const operationNames: Record<string, string> = {
  task_create: "创建任务",
  agent_run: "启动助手",
  skill_run: "运行技能",
  notify_owner: "发送提醒",
  tree_evolve: "更新行为树",
  tree_remove: "删除行为树规则",
  read: "读取文件",
  write: "写入文件",
  edit: "修改文件",
  ls: "查看目录",
  find: "查找文件",
  grep: "检索文件内容",
  code_mode: "执行程序",
  bash: "运行命令",
  process: "查看进程",
  tool_search: "查找可用工具",
  web_fetch: "阅读网页",
  web_search: "搜索网络",
  browser: "浏览网页",
  workspace_request: "申请目录权限",
};
