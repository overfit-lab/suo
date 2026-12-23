import type {
  ApprovalType,
  ContextKind,
  ConversationList,
  EventKind,
  Operation,
  Parent,
  Phase,
  StopTarget,
} from "../../../packages/contracts/behavior.ts";
import type {
  Repeat,
  ScheduleKind,
} from "../../../packages/contracts/calendar.ts";
import type { PermissionMode } from "../../../packages/contracts/permissions.ts";
import type {
  ConversationKind,
  ConversationVisibility,
  WorkspaceMode,
} from "../../../packages/contracts/conversation.ts";
import type {
  BuiltinSkill,
  Comparison,
  Provider,
} from "../../../packages/contracts/tree.ts";
import type { LearningNode, Threshold } from "../../../packages/contracts/learning.ts";

export const branchNames = {
  root: "根节点",
  safety: "安全与审批",
  context_assembly: "上下文装配",
  dispatch: "事件调度",
  self_maintenance: "自我维护",
} satisfies Record<Parent, string>;

export const phaseNames = {
  event: "事件触发",
  context: "准备对话",
  before_action: "操作前检查",
  after_action: "操作完成后",
} satisfies Record<Phase, string>;

export const eventNames = {
  "clock.tick": "时钟心跳",
  "message.received": "收到消息",
  "schedule.due": "日程到期",
  "project.changed": "项目目录发生变化",
  "project.check_failed": "项目检查失败",
  "agent.requested": "收到自动化请求",
  "conversation.replied": "子对话回复完成",
  "task.dispatched": "开始后台任务",
  "task.completed": "后台任务完成",
  "task.waiting_input": "任务等待补充",
  "task.failed": "后台任务失败",
  "task.budget_exhausted": "后台任务调用次数达到上限",
  "task.cost_exhausted": "后台任务费用达到上限",
  "task.wall_time_exhausted": "后台任务时限到达",
  "task.needs_review": "任务待核对",
  "task.cancelled": "后台任务已取消",
  "action.completed": "操作完成",
  "action.needs_review": "操作待核对",
  "action.cancelled": "操作已取消",
  "action.failed": "操作失败",
  "action.denied": "操作被拒绝",
  "intention.due": "到达跟进条件",
  "memory.confirmed": "记忆已确认",
  "approval.created": "收到审批请求",
  "approval.expired": "审批到期",
  "skill.failed": "技能执行失败",
  "skill.escalated": "技能请求协助",
  "feed.new_item": "订阅源有新内容",
  "email.message": "收到新邮件",
  message: "消息",
} satisfies Record<EventKind, string>;

export const operationNames = {
  task_list: "查看任务列表",
  task_get: "查看任务",
  commitment_list: "查看待跟进事项列表",
  commitment_get: "查看待跟进事项",
  schedule_list: "查看日程列表",
  schedule_get: "查看日程",
  rule_list: "查看规则列表",
  rule_get: "查看规则",
  skill_list: "查看技能列表",
  skill_get: "查看技能",
  conversation_list: "查看对话列表",
  conversation_get: "查看对话",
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
  review: "审查代码",
  wait_agents: "等待子任务",
  send_agent: "联系子任务",
  cancel_agent: "取消子任务",
  note_parent: "汇报进展",
  schedule_update: "更新日程",
  task_update: "更新任务",
  task_cancel: "取消任务",
  task_start: "开始任务",
  task_send: "向任务补充要求",
  intention_create: "制定计划",
  intention_cancel: "取消计划",
  open_conversation: "打开对话",
  conversation_note: "记录笔记",
  conversation_send: "向对话发送请求",
  commitment_set: "添加待跟进事项",
  commitment_close: "完成待跟进事项",
  tree_get: "查看行为树",
  workspace_guide: "读取工作区指令",
  workspace_skill: "读取工作区技能",
  rule_simulate: "试运行规则",
  skill_remove: "删除技能",
  skill_learn: "学习技能",
  progress_report: "更新进度",
  input_request: "请求补充信息",
  result_submit: "提交结果",
  create_task: "创建任务",
  agent_run: "启动助手",
  skill_run: "运行技能",
  notify_owner: "发送提醒",
  message_send: "发送消息",
  tree_evolve: "更新行为树",
  tree_edit: "编辑行为树节点",
  tree_set_agent: "设置节点助手",
  tree_set_learning: "设置学习条件",
  tree_remove: "删除行为树规则",
  read: "读取文件",
  write: "写入文件",
  edit: "修改文件",
  ls: "查看目录",
  find: "查找文件",
  grep: "检索文件内容",
  codemode: "执行程序",
  bash: "运行命令",
  powershell: "运行命令",
  process: "查看进程",
  tool_search: "查找可用工具",
  web_fetch: "阅读网页",
  web_search: "搜索网络",
  browser: "浏览网页",
  feed_subscribe: "订阅内容源",
  feed_unsubscribe: "取消订阅内容源",
  feed_list: "查看订阅列表",
  feed_read: "阅读订阅条目",
  feed_read_article: "阅读订阅正文",
  feed_poll: "检查订阅更新",
  email_list_folders: "查看邮件文件夹",
  email_search: "搜索邮件",
  email_read: "阅读邮件",
  email_mark_read: "标记邮件已读",
  email_move_folder: "移动邮件",
  email_create_draft: "创建邮件草稿",
  email_send: "发送邮件",
} satisfies Record<Operation, string>;

export const stopTargetNames = {
  run: "本次执行",
  branch: "仅当前分支",
} satisfies Record<StopTarget, string>;

export const conversationListNames = {
  task: "任务",
  commitment: "待跟进事项",
  schedule: "日程",
  rule: "规则",
  skill: "技能",
} satisfies Record<ConversationList, string>;

export const providerNames = {
  memory: "个人记忆",
  skills: "可用技能",
  tasks: "任务与待办",
  profile: "用户背景",
  schedule: "近期日程与跟进",
} satisfies Record<Provider, string>;

export const contextKindNames = {
  conversation: "对话",
  automation: "自动化唤醒",
  worker: "后台任务",
  delegate: "聊天委派",
} satisfies Record<ContextKind, string>;

export const repeatNames = {
  once: "一次",
  daily: "每天",
  weekdays: "工作日",
  weekly: "每周",
} satisfies Record<Repeat, string>;

export const scheduleKindNames = {
  reminder: "仅提醒",
  task: "拉起助手执行",
} satisfies Record<ScheduleKind, string>;

export const permissionNames = {
  plan: "规划模式",
  ask: "询问模式",
  auto: "自动模式",
  full: "完全访问",
} satisfies Record<PermissionMode, string>;

export const conversationKindNames = {
  main: "主对话",
  work: "工作对话",
} satisfies Record<ConversationKind, string>;

export const workspaceModeNames = {
  shared: "共享工作区",
  isolated: "隔离副本",
} satisfies Record<WorkspaceMode, string>;

export const visibilityNames = {
  private: "私人对话",
  shared: "共享对话",
} satisfies Record<ConversationVisibility, string>;

export const comparisonNames = {
  eq: "等于",
  ne: "不等于",
  gt: "大于",
  lt: "小于",
  gte: "至少",
  lte: "至多",
  contains: "包含",
  in: "属于",
  exists: "存在",
} satisfies Record<Comparison, string>;

export const learningNodeNames = {
  quiet_review: "静默复盘",
  dreaming: "经验整理",
  distill: "提炼规则",
} satisfies Record<LearningNode, string>;

export const builtinSkillNames = {
  ...learningNodeNames,
} satisfies Record<BuiltinSkill, string>;

export const thresholdNames = {
  turns: "有效对话轮数",
  memories: "变更的记忆条数",
  pressure: "记忆有变更且用量达到（%）",
  matches: "相同请求的成功次数",
} satisfies Record<Threshold, string>;

export const approvalNames = {
  native: "助手权限请求",
  mcp: "外部工具调用",
} satisfies Record<ApprovalType, string>;

export const memoryLabels: Record<string, string> = {
  conversation: "当前对话",
  project: "当前项目",
  private: "个人",
  scoped: "按需引用",
};

export const builtinNodeNames = {
  root: "梭",
  safety: "安全与审批",
  native: "助手权限请求",
  mcp: "外部工具调用",
  context_assembly: "上下文装配",
  personal_context: "私聊个人上下文",
  wake_context: "自主唤醒上下文",
  plan_context: "规划模式指引",
  dispatch: "事件调度",
  agent_request: "处理自动化请求",
  schedule_task: "执行定时任务",
  owner_message: "交给主助手",
  task_report: "处理任务汇报",
  skill_request: "处理技能失败",
  task_request: "运行后台任务",
  intention_request: "主动跟进",
  learning_evolution: "自主学习",
  quiet_review: "静默复盘",
  consolidation: "整理与提炼",
  dreaming: "经验整理",
  distill: "提炼规则",
  default_notice: "事件投递",
  event_reminder: "发送提醒",
  event_message: "发送消息",
  self_maintenance: "自我维护",
} as const;

export const uiNames = {
  branches: branchNames,
  phases: phaseNames,
  events: eventNames,
  operations: operationNames,
  stopTargets: stopTargetNames,
  lists: conversationListNames,
  providers: providerNames,
  comparisons: comparisonNames,
  learningNodes: learningNodeNames,
  thresholds: thresholdNames,
  approvalTypes: approvalNames,
} as const;
