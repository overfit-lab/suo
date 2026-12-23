import type { Item } from "../../packages/contracts/index.ts";
import { approvalIsLive } from "../../packages/contracts/approvals.ts";
import { resolveTimezone } from "../../packages/context/time.ts";
import {
  effectTitles,
  type Effect,
} from "../../packages/policy/effects.ts";
import type { Store } from "../../packages/storage/index.ts";

export const QQ_APPROVAL_QUERY = "待审批";
const nextStep = "请在电脑上打开梭的收件箱，核对详情后处理。";

export function pendingApproval(
  approval: Item | undefined,
  now: number,
): approval is Item {
  return (
    approval?.kind === "approval" &&
    approval.status === "pending" &&
    approvalIsLive(approval.expires, now)
  );
}

// Only use known categories. Titles, paths and arguments can contain private data.
function summary(s: Store, approval: Item) {
  const { effect, shell } = approval.details;
  let category = "确认操作";
  if (effect === "change" && !shell) category = "确认更改";
  else if (Object.hasOwn(effectTitles, effect))
    category = effectTitles[effect as Effect];
  else if (approval.type === "mcp") category = "调用外部应用";
  if (approval.expires === null) return `${category} · 等待审批`;
  const deadline = new Date(approval.expires).toLocaleString("zh-CN", {
    timeZone: resolveTimezone(s.prefs().timezone),
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
  return `${category} · ${deadline} 到期`;
}

export function approvalList(s: Store, now: number) {
  const pending = s
    .byStatus("approval", "pending")
    .filter((row) => pendingApproval(row, now))
    .sort((a, b) => (a.expires ?? Infinity) - (b.expires ?? Infinity));
  if (!pending.length) return "当前没有待审批事项。";
  const rows = pending.slice(0, 5).map((row) => summary(s, row));
  return [`待审批 ${pending.length} 项`, ...rows, nextStep].join("\n");
}

export function approvalReminder(s: Store, approval: Item) {
  const { runId, taskId } = approval.details;
  const run = runId ? s.get(runId) : undefined;
  const task = taskId ? s.get(taskId) : undefined;
  let messageId: string | undefined;
  if (taskId) {
    if (
      task?.kind !== "task" ||
      task.conversationId !== approval.conversationId
    )
      return;
    const origin = task.origin;
    messageId =
      origin && typeof origin === "object" && "messageId" in origin
        ? typeof origin.messageId === "string"
          ? origin.messageId
          : undefined
        : undefined;
  } else if (
    run?.kind === "run" &&
    run.conversationId === approval.conversationId
  ) {
    messageId = run.messageId;
  }
  if (!messageId) return;
  return {
    messageId,
    text: `待审批 · ${summary(s, approval)}\n请核对操作详情。\n是否批准本次操作？请引用本消息回复 y 批准或 n 拒绝。`,
  };
}
