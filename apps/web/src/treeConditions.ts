import type { Comparison, Guard } from "../../../packages/contracts/tree.ts";
import { comparisonIds } from "../../../packages/contracts/tree.ts";
import {
  thresholdIds,
  type Limits,
} from "../../../packages/contracts/learning.ts";
import {
  approvalTypeIds,
  contextKindIds,
  eventIds,
  isApprovalTypeId,
  isEventId,
  isOperationId,
  isPhaseId,
  operationIds,
  type Phase,
} from "../../../packages/contracts/behavior.ts";
import {
  repeats,
  scheduleKinds,
  type Repeat,
} from "../../../packages/contracts/calendar.ts";
import {
  conversationKinds,
  conversationVisibility,
  workspaceModes,
} from "../../../packages/contracts/conversation.ts";
import { permissions } from "../../../packages/contracts/permissions.ts";
import {
  proactiveIds,
  proactiveLabels,
} from "../../../packages/contracts/settings.ts";
import {
  factGroups,
  factKind,
  factPaths,
  factSpec,
  factSpecs,
  factsInGroup,
  type FactOptionSource,
} from "../../../packages/contracts/facts.ts";
import {
  approvalNames,
  comparisonNames,
  contextKindNames,
  conversationKindNames,
  eventNames,
  operationNames,
  permissionNames,
  phaseNames,
  repeatNames,
  scheduleKindNames,
  visibilityNames,
  workspaceModeNames,
} from "./treeNames.ts";
import { at } from "./treeEdits.ts";
import type { TreeItem } from "./treeModel.ts";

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

export const fields: Readonly<Record<string, string>> = Object.fromEntries(
  factPaths.map((path) => [path, factSpecs[path].label]),
);

export const fieldGroups: readonly {
  label: string;
  keys: readonly string[];
}[] = factGroups.map((group) => ({
  label: group.label,
  keys: factsInGroup(group.id),
}));

function isRepeatId(value: string): value is Repeat {
  return Object.hasOwn(repeatNames, value);
}

export function triggerTitle({ phase, on }: { phase?: string; on?: string }) {
  if (!phase) return "每次运行行为树时";
  if (!on && phase === "event") return "收到事件时";
  if (!on || phase === "context")
    return isPhaseId(phase)
      ? phaseNames[phase]
      : phase === "approval"
        ? "权限请求"
        : phase;
  if (phase === "event") return isEventId(on) ? eventNames[on] : on;
  if (phase === "approval")
    return isApprovalTypeId(on) ? approvalNames[on] : on;
  const operation = isOperationId(on) ? operationNames[on] : on;
  return `${phase === "before_action" ? "操作前" : "操作后"} · ${operation}`;
}

function scheduleOptionLabel(row: {
  title: string;
  repeat?: string;
  status?: string;
}) {
  const repeat = row.repeat && isRepeatId(row.repeat)
    ? repeatNames[row.repeat]
    : undefined;
  return [row.title, repeat, row.status === "done" ? "已结束" : undefined]
    .filter(Boolean)
    .join(" · ");
}

function optionsForSource(
  source: FactOptionSource,
  resources?: ConditionResources,
): ConditionOption[] {
  switch (source) {
    case "schedule":
      return (resources?.schedules ?? [])
        .filter((row) => row.status !== "deleted")
        .slice()
        .sort(
          (a, b) =>
            Number(a.status === "done") - Number(b.status === "done") ||
            a.title.localeCompare(b.title, "zh-CN"),
        )
        .map((row) => ({ value: row.id, label: scheduleOptionLabel(row) }));
    case "scheduleKind":
      return scheduleKinds.map((id) => ({
        value: id,
        label: scheduleKindNames[id],
      }));
    case "repeat":
      return repeats.map((id) => ({ value: id, label: repeatNames[id] }));
    case "eventKind":
      return eventIds
        .filter((id) => id !== "message")
        .map((id) => ({ value: id, label: eventNames[id] }));
    case "conversation":
      return (resources?.conversations ?? []).map((row) => ({
        value: row.id,
        label: row.title,
      }));
    case "conversationKind":
      return conversationKinds.map((id) => ({
        value: id,
        label: conversationKindNames[id],
      }));
    case "workspaceMode":
      return workspaceModes.map((id) => ({
        value: id,
        label: workspaceModeNames[id],
      }));
    case "visibility":
      return conversationVisibility.map((id) => ({
        value: id,
        label: visibilityNames[id],
      }));
    case "project":
      return (resources?.projects ?? []).map((row) => ({
        value: row.id,
        label: row.title,
      }));
    case "contextKind":
      return contextKindIds.map((id) => ({
        value: id,
        label: contextKindNames[id],
      }));
    case "permission":
      return permissions.map(({ value }) => ({
        value,
        label: permissionNames[value],
      }));
    case "proactive":
      return proactiveIds.map((id) => ({
        value: id,
        label: proactiveLabels[id],
      }));
    case "operation":
      return operationIds.map((id) => ({
        value: id,
        label: operationNames[id],
      }));
    case "approvalType":
      return approvalTypeIds.map((id) => ({
        value: id,
        label: approvalNames[id],
      }));
    case "comparison":
      return comparisonIds.map((id) => ({
        value: id,
        label: comparisonNames[id],
      }));
  }
}

export function fieldOptions(
  path: string,
  resources?: ConditionResources,
): ConditionOption[] | undefined {
  const source = factSpec(path)?.optionSource;
  if (!source) return undefined;
  return optionsForSource(source, resources);
}

export function defaultFieldValue(
  path: string,
  resources?: ConditionResources,
) {
  const kind = factKind(path);
  if (kind === "boolean") return true;
  if (kind === "number") return 0;
  if (kind === "choice") return fieldOptions(path, resources)?.[0]?.value ?? "";
  return "";
}

export function defaultOpForField(
  path: string,
  current: Comparison,
): Comparison {
  const kind = factKind(path);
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
    if (row)
      return row.status === "deleted" ? `${row.title}（已删除）` : row.title;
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
      return value ? label : (factSpec(path)?.falseLabel ?? `${label}为否`);
    if (path === "proactive" && value === "on") return "已开启主动跟进";
  }
  if (path === "hour" && op === "gte" && Number.isInteger(value) && !ref)
    return `当地时间已到 ${String(value).padStart(2, "0")}:00`;
  if (path === "learning.memories" && op === "gt" && value === 0)
    return "记忆有变更";
  const key = ref?.startsWith("limits.")
    ? thresholdIds.find((id) => id === ref.slice(7))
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
