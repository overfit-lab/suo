import type { Item } from "../contracts/index.ts";
import { approvalIsLive } from "../contracts/approvals.ts";
import { resolveTimezone } from "../context/time.ts";
import {
  effectTitles,
  type Effect,
} from "../policy/effects.ts";
import type { Store } from "../storage/index.ts";

export const QQ_APPROVAL_QUERY = "待审批";
const nextStep = "请在电脑上打开梭的收件箱，核对详情后处理。";
const MAX_TITLE_CHARS = 120;
const MAX_VALUE_CHARS = 240;
const MAX_ARGS_CHARS = 700;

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

function truncate(text: string, max: number) {
  const chars = [...text];
  return chars.length > max ? chars.slice(0, max).join("") + "…" : text;
}

function categoryOf(approval: Item) {
  const { effect, shell } = approval.details;
  if (effect === "change" && !shell) return "确认更改";
  if (Object.hasOwn(effectTitles, effect))
    return effectTitles[effect as Effect];
  if (approval.type === "mcp") return "调用外部应用";
  return "确认操作";
}

function summary(s: Store, approval: Item) {
  const category = categoryOf(approval);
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

function formatValue(value: unknown): string {
  if (typeof value === "string")
    return truncate(value.replace(/\s+/g, " ").trim(), MAX_VALUE_CHARS);
  if (value === null || typeof value !== "object") return String(value);
  try {
    return truncate(JSON.stringify(value), MAX_VALUE_CHARS);
  } catch {
    return String(value);
  }
}

function formatArgs(args: unknown): string[] {
  if (args === null || args === undefined) return [];
  if (typeof args !== "object") {
    const text = formatValue(args);
    return text ? [`参数：${text}`] : [];
  }
  const entries = Object.entries(args as Record<string, unknown>).filter(
    ([, value]) => value !== undefined,
  );
  if (!entries.length) return [];
  const lines = ["参数："];
  let used = 0;
  let omitted = false;
  for (const [key, value] of entries) {
    const line = `- ${key}: ${formatValue(value)}`;
    if (used + line.length > MAX_ARGS_CHARS && lines.length > 1) {
      omitted = true;
      break;
    }
    lines.push(line);
    used += line.length;
  }
  if (omitted) lines.push("…（其余参数可在收件箱查看）");
  return lines;
}

function detailLines(s: Store, approval: Item): string[] {
  const lines: string[] = [];
  const d =
    approval.details && typeof approval.details === "object"
      ? (approval.details as Record<string, unknown>)
      : {};
  const title =
    typeof approval.title === "string"
      ? truncate(approval.title.trim(), MAX_TITLE_CHARS)
      : "";
  if (title && title !== categoryOf(approval)) lines.push(`操作：${title}`);

  if (typeof d.taskId === "string") {
    const task = s.get(d.taskId);
    if (task?.kind === "task" && typeof task.title === "string" && task.title.trim())
      lines.push(`任务：${truncate(task.title.trim(), MAX_TITLE_CHARS)}`);
  }
  if (typeof d.projectId === "string") {
    const project = s.get(d.projectId);
    if (
      project?.kind === "project" &&
      typeof project.title === "string" &&
      project.title.trim()
    )
      lines.push(`项目：${truncate(project.title.trim(), MAX_TITLE_CHARS)}`);
  }
  if (approval.type === "mcp") {
    const connector =
      typeof d.connector === "string" ? s.get(d.connector) : undefined;
    const appName =
      typeof connector?.title === "string" && connector.title.trim()
        ? connector.title.trim()
        : typeof d.connector === "string" && d.connector.trim()
          ? d.connector.trim()
          : "已断开";
    lines.push(`应用：${truncate(appName, MAX_TITLE_CHARS)}`);
    if (typeof d.name === "string" && d.name.trim() && d.name.trim() !== title)
      lines.push(`工具：${truncate(d.name.trim(), MAX_TITLE_CHARS)}`);
  }
  if (d.hostKey && typeof d.hostKey === "object") {
    const hk = d.hostKey as Record<string, unknown>;
    const host = `${hk.user ? `${hk.user}@` : ""}${hk.target ?? ""}:${hk.port ?? ""}`;
    lines.push(`SSH 主机：${host}`);
    if (hk.fingerprint) lines.push(`主机密钥指纹：${hk.fingerprint}`);
    lines.push("说明：确认后将信任此主机密钥指纹。");
    return lines;
  }
  if (typeof d.directory === "string" && d.directory.trim())
    lines.push(`目录：${truncate(d.directory.trim(), MAX_VALUE_CHARS)}`);
  if (d.shell) {
    const args =
      d.args && typeof d.args === "object"
        ? (d.args as Record<string, unknown>)
        : {};
    if (typeof args.command === "string" && args.command.trim())
      lines.push(`命令：${truncate(args.command.trim(), MAX_ARGS_CHARS)}`);
    if (args.background) lines.push("后台运行：是");
    return lines;
  }
  if (d.name === "tree_remove")
    lines.push("说明：删除将从行为树中移除该规则，保留以往的执行记录。");
  const argLines = formatArgs(d.args);
  if (argLines.length) {
    lines.push(...argLines);
  } else if (Array.isArray(d.targets) && d.targets.length) {
    lines.push(
      `目标：${truncate(d.targets.map((item) => String(item)).join("、"), MAX_VALUE_CHARS)}`,
    );
  }
  return lines;
}

export function approvalList(s: Store, now: number) {
  const pending = s
    .byStatus("approval", "pending")
    .filter((row) => pendingApproval(row, now))
    .sort((a, b) => (a.expires ?? Infinity) - (b.expires ?? Infinity));
  if (!pending.length) return "当前没有待审批事项。";
  const rows = pending.slice(0, 5).map((row) => {
    const title =
      typeof row.title === "string"
        ? truncate(row.title.trim(), MAX_TITLE_CHARS)
        : "";
    const base = summary(s, row);
    return title && title !== categoryOf(row) ? `${base} · ${title}` : base;
  });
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
  const details = detailLines(s, approval);
  return {
    messageId,
    text: [
      `待审批 · ${summary(s, approval)}`,
      ...details,
      "是否批准本次操作？请引用本消息回复 y 批准或 n 拒绝。",
    ].join("\n"),
  };
}
