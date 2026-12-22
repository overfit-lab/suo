import type { Comparison, Guard } from "../../../packages/contracts/tree.ts";
import type { Limits, Threshold } from "../../../packages/contracts/learning.ts";
import {
  contextKindIds,
  eventIds,
  isEventId,
  isOperationId,
  operationIds,
  type Phase,
} from "../../../packages/contracts/behavior.ts";
import {
  repeats,
  scheduleKinds,
  type Repeat,
} from "../../../packages/contracts/calendar.ts";
import {
  approvalNames,
  comparisonNames,
  contextKindNames,
  eventNames,
  operationNames,
  permissionNames,
  phaseNames,
  repeatNames,
  scheduleKindNames,
} from "./treeNames.ts";
import { at } from "./treeEdits.ts";
import type { TreeItem } from "./treeModel.ts";
import { fields, fieldGroups } from "./treeConditionFields.ts";

export { fieldGroups, fields };

export type ConditionOption = { value: string; label: string };
export type ConditionResources = {
  schedules?: readonly {
    id: string;
    title: string;
    repeat?: string;
    status?: string;
  }[];
  projects?: readonly { id: string; title: string }[];
  conversations?: readonly { id: string; title: string }[];
};

export function triggerTitle({ phase, on }: { phase?: string; on?: string }) {
  if (!phase) return "每次运行行为树时";
  if (!on && phase === "event") return "收到事件时";
  if (!on || phase === "context")
    return phaseNames[phase as Phase] ?? "权限请求";
  if (phase === "event") return isEventId(on) ? eventNames[on] : on;
  if (phase === "approval")
    return approvalNames[on as keyof typeof approvalNames] ?? on;
  const operation = isOperationId(on) ? operationNames[on] : on;
  return `${phase === "before_action" ? "操作前" : "操作后"} · ${operation}`;
}

const falseLabels: Record<string, string> = {
  quiet: "处于跟进时段",
  busy: "助手空闲",
  pendingWork: "待处理工作为 0 项",
  "conversation.archived": "对话处于活跃状态",
};

const booleanPaths = new Set([
  ...Object.keys(falseLabels),
  "canWake",
  "projectCanFollow",
  "context.hasTaskReport",
  "learning.allowed",
  "learning.pendingReview",
  "learning.reviewAvailable",
]);

const numberPaths = new Set([
  "hour",
  "minute",
  "weekday",
  "learning.turns",
  "learning.memories",
  "learning.pressure",
  "pendingTasks",
  "remaining",
  "activeIntentions",
]);

const choicePaths = new Set([
  "event.scheduleId",
  "event.scheduleKind",
  "event.repeat",
  "event.kind",
  "event.projectId",
  "conversation.id",
  "conversation.kind",
  "conversation.projectId",
  "conversation.workspaceMode",
  "conversation.visibility",
  "context.kind",
  "conversation.permission",
  "proactive",
  "action.name",
]);

export type FieldKind = "boolean" | "number" | "choice" | "string";

export function fieldKind(path: string): FieldKind {
  if (booleanPaths.has(path)) return "boolean";
  if (numberPaths.has(path) || path.startsWith("limits.")) return "number";
  if (choicePaths.has(path)) return "choice";
  return "string";
}

function scheduleOptionLabel(row: {
  title: string;
  repeat?: string;
  status?: string;
}) {
  const repeat =
    row.repeat && Object.hasOwn(repeatNames, row.repeat)
      ? repeatNames[row.repeat as Repeat]
      : undefined;
  return [row.title, repeat, row.status === "done" ? "已结束" : undefined]
    .filter(Boolean)
    .join(" · ");
}

export function fieldOptions(
  path: string,
  resources?: ConditionResources,
): ConditionOption[] | undefined {
  switch (path) {
    case "event.scheduleId": {
      const list = (resources?.schedules ?? [])
        .filter((row) => row.status !== "deleted")
        .slice()
        .sort(
          (a, b) =>
            Number(a.status === "done") - Number(b.status === "done") ||
            a.title.localeCompare(b.title, "zh-CN"),
        );
      return list.map((row) => ({
        value: row.id,
        label: scheduleOptionLabel(row),
      }));
    }
    case "event.scheduleKind":
      return scheduleKinds.map((id) => ({
        value: id,
        label: scheduleKindNames[id],
      }));
    case "event.repeat":
      return repeats.map((id) => ({ value: id, label: repeatNames[id] }));
    case "conversation.id":
      return (resources?.conversations ?? []).map((row) => ({
        value: row.id,
        label: row.title,
      }));
    case "conversation.kind":
      return [
        { value: "main", label: "主对话" },
        { value: "work", label: "工作对话" },
      ];
    case "conversation.workspaceMode":
      return [
        { value: "shared", label: "共享工作区" },
        { value: "isolated", label: "隔离副本" },
      ];
    case "conversation.visibility":
      return [
        { value: "private", label: "私人对话" },
        { value: "shared", label: "共享对话" },
      ];
    case "event.projectId":
    case "conversation.projectId":
      return (resources?.projects ?? []).map((row) => ({
        value: row.id,
        label: row.title,
      }));
    case "event.kind":
      return eventIds
        .filter((id) => id !== "message")
        .map((id) => ({ value: id, label: eventNames[id] }));
    case "context.kind":
      return contextKindIds.map((id) => ({
        value: id,
        label: contextKindNames[id],
      }));
    case "conversation.permission":
      return (
        Object.keys(permissionNames) as (keyof typeof permissionNames)[]
      ).map((id) => ({ value: id, label: permissionNames[id] }));
    case "proactive":
      return [
        { value: "on", label: "开启" },
        { value: "off", label: "关闭" },
      ];
    case "action.name":
      return operationIds.map((id) => ({
        value: id,
        label: operationNames[id],
      }));
    default:
      return undefined;
  }
}

export function defaultFieldValue(
  path: string,
  resources?: ConditionResources,
) {
  const kind = fieldKind(path);
  if (kind === "boolean") return true;
  if (kind === "number") return 0;
  if (kind === "choice") return fieldOptions(path, resources)?.[0]?.value ?? "";
  return "";
}

export function defaultOpForField(
  path: string,
  current: Comparison,
): Comparison {
  const kind = fieldKind(path);
  if (kind === "boolean")
    return current === "eq" || current === "ne" || current === "exists"
      ? current
      : "eq";
  if (kind === "choice")
    return current === "eq" ||
      current === "ne" ||
      current === "in" ||
      current === "exists"
      ? current
      : "eq";
  if (kind === "number")
    return current === "contains" || current === "in" ? "gte" : current;
  return current;
}

export function formatOptionValue(
  value: string,
  path: string,
  resources?: ConditionResources,
): string {
  if (path === "event.scheduleId") {
    const row = resources?.schedules?.find((item) => item.id === value);
    if (row) return row.status === "deleted" ? `${row.title}（已删除）` : row.title;
  }
  if (path === "event.projectId" || path === "chat.projectId") {
    const row = resources?.projects?.find((item) => item.id === value);
    if (row) return row.title;
  }
  const match = fieldOptions(path, resources)?.find(
    (item) => item.value === value,
  );
  return match?.label ?? value;
}

function readable(
  value: unknown,
  path?: string,
  resources?: ConditionResources,
): string {
  if (Array.isArray(value))
    return value.map((item) => readable(item, path, resources)).join("、");
  if (typeof value === "boolean") return value ? "是" : "否";
  if (path && typeof value === "string")
    return formatOptionValue(value, path, resources);
  return String(value ?? "");
}

export function describeGuard(
  guard: Guard,
  limits?: Limits,
  resources?: ConditionResources,
): string {
  if ("not" in guard)
    return `取反（${describeGuard(guard.not, limits, resources)}）`;
  if (!("path" in guard)) {
    const all = "all" in guard;
    return (all ? guard.all : guard.any)
      .map((child) => {
        const text = describeGuard(child, limits, resources);
        return (all ? "any" in child : "all" in child) ? `（${text}）` : text;
      })
      .join(all ? " 且 " : " 或 ");
  }
  const { path, op, ref, value } = guard;
  const label = fields[path] ?? path;
  if (op === "exists")
    return path.startsWith("event.") ? `事件包含${label}` : `存在${label}`;
  if (op === "ne" && !ref && value === "") return `${label}非空`;
  if (op === "eq" && !ref) {
    if (typeof value === "boolean")
      return value ? label : (falseLabels[path] ?? `${label}为否`);
    if (path === "proactive" && value === "on") return "已开启主动跟进";
  }
  if (path === "hour" && op === "gte" && Number.isInteger(value) && !ref)
    return `当地时间已到 ${String(value).padStart(2, "0")}:00`;
  if (path === "learning.memories" && op === "gt" && value === 0)
    return "记忆有变更";
  const key = ref?.startsWith("limits.")
    ? (ref.slice(7) as Threshold)
    : undefined;
  const right =
    key && limits && Object.hasOwn(limits, key)
      ? String(limits[key])
      : ref
        ? (fields[ref] ?? ref)
        : readable(value, path, resources);
  if (
    path === "learning.pressure" &&
    (typeof value === "number" || key === "pressure")
  )
    return `记忆用量 ${comparisonNames[op]} ${right}%`;
  return `${label} ${comparisonNames[op]} ${right}`;
}

export function triggerOf(path: TreeItem[]) {
  const sources = path.map((item) => item.draft?.spec ?? item.entry);
  return {
    phase: sources.find((n) => n?.phase)?.phase,
    on: sources.find((n) => n?.on)?.on,
  };
}

type ConditionLine = { label: string; text: string | string[] };
function nodeOf(item: TreeItem) {
  return item.draft ? at(item.draft.spec.root, item.path!) : item.entry;
}
function preceding(parent: TreeItem, child: TreeItem) {
  const index = parent.children!.findIndex((n) => n.id === child.id);
  if (index < 1) return;
  const earlier = parent.children!.slice(0, index);
  if (parent.type === "selector")
    return index === 1
      ? `「${earlier[0].title}」未命中`
      : `「${parent.title}」前 ${index} 项均未命中`;
  if (parent.type === "sequence")
    return earlier
      .map((n) =>
        n.type === "condition" ? n.detail : `「${n.title}」执行成功`,
      )
      .join(" 且 ");
}
export function conditionLines(
  path: TreeItem[],
  limits: Limits,
  when: Guard | undefined,
  resources?: ConditionResources,
) {
  const current = path[0];
  const lines: ConditionLine[] = [
    { label: "触发时机", text: triggerTitle(triggerOf(path)) },
  ];
  if (current.requires)
    lines.push({
      label: "必要条件",
      text: describeGuard(current.requires, limits, resources),
    });
  if (when) {
    if ("any" in when)
      lines.push({
        label: "满足任一项",
        text: when.any.map((child) => describeGuard(child, limits, resources)),
      });
    else
      lines.push({
        label: "附加条件",
        text: describeGuard(when, limits, resources),
      });
  }
  const order: string[] = [];
  for (let i = path.length - 1; i > 0; i--) {
    const item = path[i];
    if (item.enabled === false)
      lines.push({ label: "上级状态", text: `「${item.title}」已停用` });
    const guards = [item.requires, nodeOf(item)?.when].filter(
      (value): value is Guard => !!value,
    );
    if (guards.length)
      lines.push({
        label: item.title,
        text: describeGuard({ all: guards }, limits, resources),
      });
    const previous = preceding(item, path[i - 1]);
    if (previous) order.push(previous);
  }
  if (order.length) lines.push({ label: "分支顺序", text: order.join("，") });
  return lines;
}
