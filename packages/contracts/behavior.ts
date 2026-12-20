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
export const modifiers = [
  "retry",
  "cooldown",
  "timeout",
  "inverter",
  "force_success",
];
export type AgentNode = { type: "agent"; agent?: string; reason?: string };
export const stopTargets = { run: "本次执行", branch: "仅当前分支" } as const;
const effects = ["remind", "agent", "skill", "nothing", "stop"];
export const actionsFor: Record<Phase, string[]> = {
  event: effects,
  context: ["inject"],
  before_action: ["ask", "stop", "nothing"],
  after_action: effects,
};

export const conversationLists = {
  task: "任务",
  topic: "话题",
  commitment: "待跟进事项",
  schedule: "日程",
  rule: "规则",
  skill: "技能",
};
export const operationNames: Record<string, string> = {
  ...Object.fromEntries(
    Object.entries(conversationLists).flatMap(([name, title]) => [
      [name + "_list", "查看" + title + "列表"],
      [name + "_get", "查看" + title],
    ]),
  ),
  chat_list: "查看聊天列表",
  chat_get: "查看聊天",
  project_list: "查看项目列表",
  project_get: "查看项目",
  agent_list: "查看助手列表",
  intention_list: "查看跟进计划",
  history_search: "搜索聊天记录",
  message_get: "阅读消息",
  memory_search: "搜索记忆",
  memory_get: "读取记忆",
  memory_propose: "添加记忆",
  time_get: "查看时间",
  status_get: "查看进度",
  artifact_get: "读取附件",
  artifact_create: "生成文件",
  schedule_create: "创建日程",
  schedule_cancel: "删除日程",
  schedule_outcome: "记录日程结果",
  delegate: "委派任务",
  note_parent: "向父任务汇报",
  workspace_guide: "查阅工作区指令",
  workspace_skill: "读取工作区技能",
  schedule_update: "更新日程",
  task_update: "更新任务",
  task_cancel: "取消任务",
  intention_create: "制定计划",
  intention_cancel: "取消计划",
  topic_create: "创建话题",
  topic_link: "关联话题",
  topic_update: "更新话题",
  chat_open: "打开聊天",
  chat_note: "记录笔记",
  chat_send: "发送消息",
  commitment_set: "添加待跟进事项",
  commitment_close: "完成待跟进事项",
  tree_get: "查看行为树",
  rule_simulate: "试运行规则",
  skill_check: "检查技能",
  skill_test: "测试技能",
  skill_remove: "删除技能",
  skill_learn: "学习技能",
  agent_spawn: "启动助手",
  agent_send: "联系助手",
  agent_status: "查看助手进度",
  progress_report: "更新进度",
  input_request: "请求补充信息",
  result_submit: "提交结果",
  task_create: "创建任务",
  agent_run: "启动助手",
  skill_run: "运行技能",
  notify_owner: "发送提醒",
  tree_evolve: "更新行为树",
  tree_set_agent: "设置节点助手",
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
