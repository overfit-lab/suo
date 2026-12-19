import type { Item } from "../../packages/contracts/index.ts";
import { directoryPermission } from "../../packages/contracts/workspace.ts";
import { resolveTimezone } from "../../packages/context/time.ts";
import {
  effectTitles,
  type Effect,
} from "../../packages/permissions/effects.ts";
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
    approval.expires > now
  );
}

// Only use known categories. Titles, paths and arguments can contain private data.
function summary(s: Store, approval: Item) {
  const { workspace, effect, shell } = approval.details;
  let category = "确认操作";
  if (workspace) category = directoryPermission.title;
  else if (effect === "change" && !shell) category = "确认更改";
  else if (Object.hasOwn(effectTitles, effect))
    category = effectTitles[effect as Effect];
  else if (approval.type === "mcp") category = "调用外部应用";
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
    .sort((a, b) => a.expires - b.expires);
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
      task.chat !== (approval.originChat ?? approval.chat)
    )
      return;
    if (approval.originChat && task.targetChat !== approval.chat) return;
    messageId = task.source;
  } else if (run?.kind === "run" && run.chat === approval.chat) {
    messageId = run.messageId;
  }
  if (!messageId) return;
  const prompt =
    approval.details.workspace && !approval.details.directory
      ? "请在收件箱选择项目目录，或引用本消息回复 n 拒绝。"
      : "是否批准本次操作？请引用本消息回复 y 批准或 n 拒绝。";
  return {
    messageId,
    text: `待审批 · ${summary(s, approval)}\n请在收件箱核对详情。\n${prompt}`,
  };
}
