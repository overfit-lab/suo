export const quotaFields = {
  dailyAutonomous: {
    title: "每天自动唤醒次数",
    period: "day",
    note: "填 0 暂停自动唤醒。",
  },
  dailyBackground: {
    title: "每天后台任务次数",
    period: "day",
    note: "填 0 关闭后台执行。",
  },
  tokens: {
    title: "每轮词元上限",
    period: "turn",
    note: "累计新增输入和输出，缓存读取单独统计。",
  },
  cost: {
    title: "每轮费用上限（美元）",
    period: "turn",
    note: "按模型服务提供的价格估算，包含缓存费用。",
  },
} as const;
export type QuotaKey = keyof typeof quotaFields;
// Pi reports cache writes separately from ordinary input. Cache reads reuse existing input.
export const newInputTokens = (usage: { input: number; cacheWrite: number }) =>
  usage.input + usage.cacheWrite;
export const memoryLabels: Record<string, string> = {
  chat: "当前聊天",
  project: "当前项目",
  private: "个人",
  scoped: "按需引用",
};
export const eventNames: Record<string, string> = {
  "message.received": "收到消息",
  "calendar.meeting_soon": "会议开始前 10 分钟",
  "schedule.due": "提醒到期",
  "project.changed": "项目目录发生变化",
  "agent.requested": "收到自动化请求",
  "task.dispatched": "开始后台任务",
  "task.completed": "后台任务完成",
  "task.waiting_input": "任务等待补充",
  "task.failed": "后台任务失败",
  "task.needs_review": "任务待核对",
  "task.cancelled": "后台任务已取消",
  "action.completed": "操作完成",
  "action.needs_review": "操作待核对",
  "action.cancelled": "操作已取消",
  "action.failed": "操作失败",
  "action.denied": "操作被拒绝",
  "intention.due": "到达跟进条件",
  "memory.confirmed": "记忆已确认",
  "approval.expired": "审批到期",
  "skill.failed": "技能执行失败",
  "skill.escalated": "技能请求协助",
};

export function learningCapabilities(mode: string) {
  return {
    execute: mode !== "off",
    author: mode !== "off" && mode !== "frozen",
  };
}
