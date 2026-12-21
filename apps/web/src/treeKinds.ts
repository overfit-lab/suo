import {
  branches,
  modifiers,
} from "../../../packages/contracts/behavior.ts";
import { operationNames } from "./treeNames.ts";
import {
  ArrowRight,
  ArrowRightLeft,
  Bell,
  Blocks,
  Bot,
  Check,
  CircleMinus,
  CircleStop,
  createLucideIcon,
  FileInput,
  Filter,
  Hourglass,
  MessageSquareText,
  QuestionMark,
  RotateCw,
  ShieldCheck,
  Timer,
  type LucideIcon,
} from "lucide-react";

export const nodeCategories = [
  { id: "branch", name: "组合" },
  { id: "action", name: "动作" },
  { id: "condition", name: "条件" },
  { id: "modifier", name: "装饰" },
] as const;
export type NodeCategory = (typeof nodeCategories)[number]["id"];
function nodeCategory(type: string): NodeCategory {
  if (branches.includes(type)) return "branch";
  if (modifiers.includes(type)) return "modifier";
  return type === "condition" ? "condition" : "action";
}

const Parallel = createLucideIcon("Parallel", [
  ["path", { d: "M3 7h18m-4-4 4 4-4 4", key: "upper" }],
  ["path", { d: "M3 17h18m-4-4 4 4-4 4", key: "lower" }],
]);

function kind(name: string, icon: LucideIcon, description: string) {
  return { name, icon, description };
}

const kinds = {
  selector: kind("择一执行", QuestionMark, "依次尝试，首个成功即结束"),
  sequence: kind("顺序执行", ArrowRight, "依次执行，任一步失败即结束"),
  parallel: kind("并行执行", Parallel, "同时运行各分支"),
  timeout: kind("执行限时", Timer, "超时后停止当前分支"),
  inverter: kind("反转结果", ArrowRightLeft, "将成功与失败互换"),
  retry: kind("失败重试", RotateCw, "动作失败后重新尝试"),
  cooldown: kind("冷却时间", Hourglass, "暂时跳过重复触发"),
  force_success: kind("忽略失败", Check, "继续执行后续步骤"),
  condition: kind("条件判断", Filter, "根据输入选择分支"),
  agent: kind("交给助手", Bot, "选择处理这一步的助手"),
  skill: kind(operationNames.skill_run, Blocks, "使用已保存的技能版本"),
  remind: kind(operationNames.notify_owner, Bell, "把提醒发送到收件箱"),
  message: kind(
    operationNames.message_send,
    MessageSquareText,
    "发到当前聊天，供助手后续参考。发送后助手保持待命。",
  ),
  inject: kind("补充资料", FileInput, "为本轮对话提供资料"),
  ask: kind("请求审批", ShieldCheck, "等待你确认后再执行"),
  stop: kind("停止执行", CircleStop, "停止本次执行"),
  nothing: kind("不执行操作", CircleMinus, "直接返回成功"),
};

export const nodeKinds = Object.fromEntries(
  Object.entries(kinds).map(([type, kind]) => {
    const category = nodeCategory(type);
    const tone = category === "action" ? type : category;
    return [type, { ...kind, category, tone }];
  }),
);
