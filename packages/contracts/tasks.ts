import { z } from "zod";

export const taskTarget = z.enum(["current", "new"]).default("current");
export type TaskTarget = z.infer<typeof taskTarget>;

export const taskStatuses = [
  "pending_dispatch",
  "queued",
  "running",
  "waiting_input",
  "completed",
  "failed",
  "cancelled",
  "needs_review",
  "budget_exhausted",
  "cost_exhausted",
  "wall_time_exhausted",
  "blocked",
] as const;
export type TaskStatus = (typeof taskStatuses)[number];

export const terminalTaskStatuses = [
  "completed",
  "failed",
  "cancelled",
] as const satisfies readonly TaskStatus[];
export const limitTaskStatuses = [
  "budget_exhausted",
  "cost_exhausted",
  "wall_time_exhausted",
] as const satisfies readonly TaskStatus[];
export const activeTaskStatuses = [
  "queued",
  "pending_dispatch",
  "running",
] as const satisfies readonly TaskStatus[];
export const resumableTaskStatuses = [
  "queued",
  "pending_dispatch",
  "running",
  "waiting_input",
  "completed",
  "failed",
  "needs_review",
  ...limitTaskStatuses,
  "cancelled",
] as const satisfies readonly TaskStatus[];
export const dispatchableTaskStatuses = [
  "queued",
  "pending_dispatch",
  "running",
  "waiting_input",
  "completed",
  "failed",
  "needs_review",
  ...limitTaskStatuses,
  "blocked",
] as const satisfies readonly TaskStatus[];
export const retryableTaskStatuses = [
  "failed",
  "blocked",
  "pending_dispatch",
  "waiting_input",
  "cancelled",
  ...limitTaskStatuses,
] as const satisfies readonly TaskStatus[];
export const continueTaskStatuses = [
  "waiting_input",
  "completed",
  "failed",
  "needs_review",
  ...limitTaskStatuses,
] as const satisfies readonly TaskStatus[];

export const completableTaskStatuses = [
  "pending_dispatch",
  "waiting_input",
  "needs_review",
] as const satisfies readonly TaskStatus[];
export const attentionTaskStatuses = [
  "completed",
  "waiting_input",
  "needs_review",
] as const satisfies readonly TaskStatus[];

const terminalSet = new Set<string>(terminalTaskStatuses);
const limitSet = new Set<string>(limitTaskStatuses);
const activeSet = new Set<string>(activeTaskStatuses);
const resumableSet = new Set<string>(resumableTaskStatuses);
const dispatchableSet = new Set<string>(dispatchableTaskStatuses);
const retryableSet = new Set<string>(retryableTaskStatuses);
const continueSet = new Set<string>(continueTaskStatuses);
const completableSet = new Set<string>(completableTaskStatuses);
const attentionSet = new Set<string>(attentionTaskStatuses);

export function isTerminalTaskStatus(status: string): boolean {
  return terminalSet.has(status);
}

export function isLimitTaskStatus(status: string): boolean {
  return limitSet.has(status);
}

export function isActiveTaskStatus(status: string): boolean {
  return activeSet.has(status);
}

export function isResumableTaskStatus(status: string): boolean {
  return resumableSet.has(status);
}

export function isDispatchableTaskStatus(status: string): boolean {
  return dispatchableSet.has(status);
}

export function isRetryableTaskStatus(status: string): boolean {
  return retryableSet.has(status);
}

export function isContinueTaskStatus(status: string): boolean {
  return continueSet.has(status);
}

export function isCompletableTaskStatus(status: string): boolean {
  return completableSet.has(status);
}

export function isAttentionTaskStatus(status: string): boolean {
  return attentionSet.has(status);
}

export function canCancelTask(status: string): boolean {
  return status !== "cancelled";
}

export const turnLimitReached = (status: string, budget?: { cost?: number }) =>
  status === "budget_exhausted" ||
  status === "wall_time_exhausted" ||
  (status === "cost_exhausted" && budget !== undefined && budget.cost == null);

export function canContinueTask(status: string, budget?: { cost?: number }) {
  return continueSet.has(status) || turnLimitReached(status, budget);
}

export function canSendTaskFollowUp(status: string) {
  return activeSet.has(status) || continueSet.has(status);
}

export function nextTaskStatusAfterRun(taskStatus: string): string {
  switch (taskStatus) {
    case "completed":
      return "completed";
    case "cancelled":
      return "cancelled";
    case "waiting_input":
      return "waiting_input";
    case "budget_exhausted":
    case "cost_exhausted":
    case "wall_time_exhausted":
      return taskStatus;
    case "failed":
      return "failed";
    default:
      return "needs_review";
  }
}

export const reportEntrySchema = z.object({
  id: z.string(),
  attempt: z.number(),
  status: z.string(),
  conversationId: z.string().optional(),
  title: z.string().optional(),
  progress: z.string().optional(),
  next: z.string().optional(),
  question: z.string().nullable().optional(),
  result: z.string().nullable().optional(),
  error: z.string().nullable().optional(),
  artifacts: z.array(z.string()).optional(),
});
export const reportSchema = z.array(reportEntrySchema);
export type TaskReportEntry = z.infer<typeof reportEntrySchema>;
export type TaskReport = TaskReportEntry[];
