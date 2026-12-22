export const backendLabels: Record<string, string> = {
  "": "选择助手",
  tree: "行为树",
  codex: "Codex",
  claude: "Claude Code",
  gemini: "Gemini CLI",
  opencode: "OpenCode",
  copilot: "GitHub Copilot",
  cursor: "Cursor",
  antigravity: "Antigravity",
  qwen: "Qwen Code",
  kiro: "Kiro",
  kimi: "Kimi",
  grok: "Grok",
  goose: "Goose",
  cline: "Cline",
  kilo: "Kilo",
};
export const labelOf = (b: string) =>
  backendLabels[b] ||
  b
    .replace(/^pi\/[^/]+\//, "")
    .replace(/-acp$/, "")
    .replace(/^gpt-/i, "GPT-")
    .replace(/^./, (letter) => letter.toUpperCase());
export const effortLabels: Record<string, string> = {
  off: "关闭",
  none: "关闭",
  minimal: "极低",
  low: "低",
  medium: "中",
  high: "高",
  xhigh: "极高",
  max: "最高",
  auto: "自动",
};
export const stateLabels: Record<string, string> = {
  unreported: "助手未报告结果",
  queued: "排队中",
  pending_dispatch: "待办",
  running: "运行中",
  completed: "已完成",
  waiting_input: "等待补充",
  budget_exhausted: "本轮额度已用完",
  cost_exhausted: "已达到费用上限",
  wall_time_exhausted: "已达到时限",
  waiting_approval: "待审批",
  cancelled: "已取消",
  failed: "失败",
  blocked: "已阻塞",
  needs_review: "待核对",
  pending: "待处理",
  denied: "已拒绝",
  expired: "审批已超时",
  approved: "已批准",
  active: "已启用",
  disabled: "已暂停",
  provisional: "试用中",
  effective: "已验证",
  confirmed: "已确认",
  archived: "已归档",
  proposed: "待审核",
  done: "已结束",
};
