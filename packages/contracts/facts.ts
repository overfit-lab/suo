import { thresholdFields } from "./learning.ts";

export type FactKind = "boolean" | "number" | "choice" | "string";

export type FactOptionSource =
  | "schedule"
  | "scheduleKind"
  | "repeat"
  | "eventKind"
  | "conversation"
  | "workspaceMode"
  | "visibility"
  | "project"
  | "contextKind"
  | "permission"
  | "proactive"
  | "operation"
  | "approvalType"
  | "comparison";

export interface FactSpec {
  readonly path: string;
  readonly label: string;
  readonly kind: FactKind;
  readonly group: string;
  readonly falseLabel?: string;
  readonly optionSource?: FactOptionSource;
}

export const factGroups: readonly { readonly id: string; readonly label: string }[] =
  [
    { id: "event", label: "日程与事件" },
    { id: "conversation", label: "聊天与上下文" },
    { id: "runtime", label: "时间与运行状态" },
    { id: "learning", label: "学习与门槛" },
    { id: "action", label: "操作检查" },
  ];

export const factSpecs: Readonly<Record<string, FactSpec>> = {
  "event.scheduleId": {
    path: "event.scheduleId",
    label: "日程",
    kind: "choice",
    group: "event",
    optionSource: "schedule",
  },
  "event.scheduleKind": {
    path: "event.scheduleKind",
    label: "日程类型",
    kind: "choice",
    group: "event",
    optionSource: "scheduleKind",
  },
  "event.repeat": {
    path: "event.repeat",
    label: "日程重复频率",
    kind: "choice",
    group: "event",
    optionSource: "repeat",
  },
  "event.note": {
    path: "event.note",
    label: "日程备注",
    kind: "string",
    group: "event",
  },
  "event.kind": {
    path: "event.kind",
    label: "事件类型",
    kind: "choice",
    group: "event",
    optionSource: "eventKind",
  },
  "event.title": {
    path: "event.title",
    label: "标题",
    kind: "string",
    group: "event",
  },
  "event.text": {
    path: "event.text",
    label: "消息内容",
    kind: "string",
    group: "event",
  },
  "event.source": {
    path: "event.source",
    label: "事件来源",
    kind: "string",
    group: "event",
  },
  "event.projectId": {
    path: "event.projectId",
    label: "事件项目",
    kind: "choice",
    group: "event",
    optionSource: "project",
  },
  "event.notice": {
    path: "event.notice",
    label: "提醒内容",
    kind: "string",
    group: "event",
  },
  "event.chatMessage": {
    path: "event.chatMessage",
    label: "聊天消息",
    kind: "string",
    group: "event",
  },
  "event.taskReport": {
    path: "event.taskReport",
    label: "任务进展报告",
    kind: "string",
    group: "event",
  },
  "event.standalone": {
    path: "event.standalone",
    label: "独立请求",
    kind: "boolean",
    group: "event",
    falseLabel: "附带上下文请求",
  },
  "event.value": {
    path: "event.value",
    label: "事件值",
    kind: "string",
    group: "event",
  },
  "context.kind": {
    path: "context.kind",
    label: "执行场景",
    kind: "choice",
    group: "conversation",
    optionSource: "contextKind",
  },
  "context.hasTaskReport": {
    path: "context.hasTaskReport",
    label: "包含任务汇报",
    kind: "boolean",
    group: "conversation",
    falseLabel: "不包含任务汇报",
  },
  "conversation.id": {
    path: "conversation.id",
    label: "所在对话",
    kind: "choice",
    group: "conversation",
    optionSource: "conversation",
  },
  "conversation.branched": {
    path: "conversation.branched", label:"从其他对话分叉",kind:"boolean",group:"conversation",falseLabel:"独立新建的对话",
  },
  "conversation.permission": {
    path: "conversation.permission",
    label: "权限模式",
    kind: "choice",
    group: "conversation",
    optionSource: "permission",
  },
  "conversation.workspaceMode": {
    path: "conversation.workspaceMode",
    label: "工作方式",
    kind: "choice",
    group: "conversation",
    optionSource: "workspaceMode",
  },
  "conversation.visibility": {
    path: "conversation.visibility",
    label: "可见范围",
    kind: "choice",
    group: "conversation",
    optionSource: "visibility",
  },
  "conversation.archived": {
    path: "conversation.archived",
    label: "对话已归档",
    kind: "boolean",
    group: "conversation",
    falseLabel: "对话处于活跃状态",
  },
  "conversation.projectId": {
    path: "conversation.projectId",
    label: "所属项目",
    kind: "choice",
    group: "conversation",
    optionSource: "project",
  },
  now: { path: "now", label: "当前时间戳", kind: "number", group: "runtime" },
  hour: { path: "hour", label: "当前小时", kind: "number", group: "runtime" },
  minute: { path: "minute", label: "当前分钟", kind: "number", group: "runtime" },
  weekday: {
    path: "weekday",
    label: "星期（1-7）",
    kind: "number",
    group: "runtime",
  },
  quiet: {
    path: "quiet",
    label: "处于免打扰时段",
    kind: "boolean",
    group: "runtime",
    falseLabel: "处于跟进时段",
  },
  busy: {
    path: "busy",
    label: "助手忙碌",
    kind: "boolean",
    group: "runtime",
    falseLabel: "助手空闲",
  },
  proactive: {
    path: "proactive",
    label: "主动跟进设置",
    kind: "choice",
    group: "runtime",
    optionSource: "proactive",
  },
  canWake: {
    path: "canWake",
    label: "允许自动唤醒",
    kind: "boolean",
    group: "runtime",
    falseLabel: "不允许自动唤醒",
  },
  remaining: {
    path: "remaining",
    label: "剩余自动唤醒次数",
    kind: "number",
    group: "runtime",
  },
  pendingWork: {
    path: "pendingWork",
    label: "有排队中的工作",
    kind: "boolean",
    group: "runtime",
    falseLabel: "待处理工作为 0 项",
  },
  pendingTasks: {
    path: "pendingTasks",
    label: "等待补充的任务数",
    kind: "number",
    group: "runtime",
  },
  activeIntentions: {
    path: "activeIntentions",
    label: "待跟进事项数",
    kind: "number",
    group: "runtime",
  },
  projectCanFollow: {
    path: "projectCanFollow",
    label: "允许项目跟进",
    kind: "boolean",
    group: "runtime",
    falseLabel: "不允许项目跟进",
  },
  "learning.allowed": {
    path: "learning.allowed",
    label: "允许学习",
    kind: "boolean",
    group: "learning",
    falseLabel: "未允许学习",
  },
  "learning.chatBusy": {
    path: "learning.chatBusy",
    label: "当前聊天正在处理消息",
    kind: "boolean",
    group: "learning",
    falseLabel: "当前聊天空闲",
  },
  "learning.evolutionAvailable": {
    path: "learning.evolutionAvailable",
    label: "可以演化技能与规则",
    kind: "boolean",
    group: "learning",
    falseLabel: "暂缓演化技能与规则",
  },
  "learning.idleSeconds": {
    path: "learning.idleSeconds",
    label: "全局空闲时长（秒）",
    kind: "number",
    group: "learning",
  },
  "learning.uncurated": {
    path: "learning.uncurated",
    label: "待归整经历数",
    kind: "number",
    group: "learning",
  },
  "learning.sinceCuration": {
    path: "learning.sinceCuration",
    label: "距上次归整时长（秒）",
    kind: "number",
    group: "learning",
  },
  "learning.quietSeconds": {
    path: "learning.quietSeconds",
    label: "会话静默时长（秒）",
    kind: "number",
    group: "learning",
  },
  "learning.reviewTurns": {
    path: "learning.reviewTurns",
    label: "待整合轮数",
    kind: "number",
    group: "learning",
  },
  "learning.reviewSubstantive": {
    path: "learning.reviewSubstantive",
    label: "对话包含实质内容",
    kind: "boolean",
    group: "learning",
    falseLabel: "仅包含简短寒暄",
  },
  "learning.preLossPending": {
    path: "learning.preLossPending",
    label: "压缩或归档前待抢救记忆",
    kind: "boolean",
    group: "learning",
    falseLabel: "无待抢救记忆",
  },
  "learning.pendingReview": {
    path: "learning.pendingReview",
    label: "有待整合对话",
    kind: "boolean",
    group: "learning",
    falseLabel: "没有待整合对话",
  },
  "learning.reviewAvailable": {
    path: "learning.reviewAvailable",
    label: "可以整合记忆",
    kind: "boolean",
    group: "learning",
    falseLabel: "暂缓整合记忆",
  },
  "learning.skillAvailable": {
    path: "learning.skillAvailable",
    label: "可以总结技能",
    kind: "boolean",
    group: "learning",
    falseLabel: "暂缓总结技能",
  },
  "learning.skillTasks": {
    path: "learning.skillTasks",
    label: "待总结的已完成任务数",
    kind: "number",
    group: "learning",
  },
  "learning.skillActions": {
    path: "learning.skillActions",
    label: "待总结的实质工具操作数",
    kind: "number",
    group: "learning",
  },
  "learning.skillIssues": {
    path: "learning.skillIssues",
    label: "待修复的技能问题数",
    kind: "number",
    group: "learning",
  },
  "learning.turns": {
    path: "learning.turns",
    label: "有效对话轮数",
    kind: "number",
    group: "learning",
  },
  "learning.globalTurns": {
    path: "learning.globalTurns",
    label: "跨对话累计有效轮数",
    kind: "number",
    group: "learning",
  },
  "learning.globalTasks": {
    path: "learning.globalTasks",
    label: "跨对话累计完成任务数",
    kind: "number",
    group: "learning",
  },
  "learning.frictionCount": {
    path: "learning.frictionCount",
    label: "近期行为摩擦次数",
    kind: "number",
    group: "learning",
  },
  "learning.sinceTreeEvolution": {
    path: "learning.sinceTreeEvolution",
    label: "距上次行为树演化时长（秒）",
    kind: "number",
    group: "learning",
  },
  "learning.memories": {
    path: "learning.memories",
    label: "变更的记忆条数",
    kind: "number",
    group: "learning",
  },
  "learning.pressure": {
    path: "learning.pressure",
    label: "记忆用量（%）",
    kind: "number",
    group: "learning",
  },
  "limits.reviewTurns": {
    path: "limits.reviewTurns",
    label: "记忆整合轮数门槛",
    kind: "number",
    group: "learning",
  },
  "limits.skillActions": {
    path: "limits.skillActions",
    label: "技能总结操作数门槛",
    kind: "number",
    group: "learning",
  },
  "limits.turns": {
    path: "limits.turns",
    label: "行为树演化轮数门槛",
    kind: "number",
    group: "learning",
  },
  "limits.memories": {
    path: "limits.memories",
    label: "记忆条数门槛",
    kind: "number",
    group: "learning",
  },
  "limits.pressure": {
    path: "limits.pressure",
    label: "用量门槛",
    kind: "number",
    group: "learning",
  },
  "action.name": {
    path: "action.name",
    label: "操作名称",
    kind: "choice",
    group: "action",
    optionSource: "operation",
  },
  "action.status": {
    path: "action.status",
    label: "操作状态",
    kind: "string",
    group: "action",
  },
};

export const factPaths = Object.keys(factSpecs);

export function factSpec(path: string): FactSpec | undefined {
  return factSpecs[path];
}

const limitPaths = new Set(
  Object.keys(thresholdFields).map((key) => `limits.${key}`),
);
const resultPath = /^results\.[a-zA-Z][\w]{0,63}(?:\.[a-zA-Z0-9_-]{1,64})*$/;
const eventFieldPath = /^event\.[a-zA-Z][\w.-]{0,63}$/;

export function isKnownFactPath(path: string): boolean {
  return (
    Object.hasOwn(factSpecs, path) ||
    limitPaths.has(path) ||
    resultPath.test(path) ||
    eventFieldPath.test(path)
  );
}

export function factKind(path: string): FactKind {
  return factSpecs[path]?.kind ?? "string";
}

export function factsInGroup(group: string): string[] {
  return Object.values(factSpecs)
    .filter((spec) => spec.group === group)
    .map((spec) => spec.path);
}

export type Facts = Record<string, any>;

export type BehaviorNode = {
  type: string;
  children?: BehaviorNode[];
  [key: string]: any;
};

export function readFact(facts: Facts, path: string): unknown {
  return path
    .split(".")
    .reduce<any>(
      (value, key) =>
        value != null && Object.hasOwn(value, key) ? value[key] : undefined,
      facts,
    );
}
