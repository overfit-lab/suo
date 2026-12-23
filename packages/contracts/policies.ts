export const workspaceLimits = {
  projectWorkers: {
    title: "目录任务并发上限",
    note: "本机目录和 SSH 目录共用。填 0 允许全部后台任务同时运行。",
  },
} as const;
export const maxWorkers = 64;

export const delegationSettings = {
  depth: "2",
  maxDepth: 16,
  tellBudget: "never",
} as const;

export { turnLimitReached } from "./tasks.ts";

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
export interface LearningCapabilities {
  readonly execute: boolean;
  readonly author: boolean;
  readonly autoApply: boolean;
  readonly autoEnableRules: boolean;
  readonly admitSkills: boolean;
  readonly requireReview: boolean;
}

export function learningCapabilities(mode: string): LearningCapabilities {
  const execute = mode !== "off";
  const author = execute && mode !== "frozen";
  const automatic = mode === "on";
  return {
    execute,
    author,
    autoApply: automatic,
    autoEnableRules: automatic,
    admitSkills: automatic,
    requireReview: mode === "review_first",
  };
}
