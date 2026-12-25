import {
  nodeSpecs,
  nodeTypeIds,
  type NodeCategory,
  type NodeType,
} from "../../../../packages/contracts/nodes.ts";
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

export type { NodeCategory };

export const nodeCategories = [
  { id: "branch", name: "组合" },
  { id: "action", name: "动作" },
  { id: "condition", name: "条件" },
  { id: "modifier", name: "装饰" },
] as const satisfies readonly { readonly id: NodeCategory; readonly name: string }[];

const Parallel = createLucideIcon("Parallel", [
  ["path", { d: "M3 7h18m-4-4 4 4-4 4", key: "upper" }],
  ["path", { d: "M3 17h18m-4-4 4 4-4 4", key: "lower" }],
]);

type NodeKindDefinition = {
  name: string;
  icon: LucideIcon;
  description: string;
};

const definitions: Record<NodeType, NodeKindDefinition> = {
  selector: {
    name: "择一执行",
    icon: QuestionMark,
    description: "依次尝试，首个成功即结束",
  },
  sequence: {
    name: "顺序执行",
    icon: ArrowRight,
    description: "依次执行，任一步失败即结束",
  },
  parallel: {
    name: "并行执行",
    icon: Parallel,
    description: "同时运行各分支",
  },
  timeout: {
    name: "执行限时",
    icon: Timer,
    description: "超时后停止当前分支",
  },
  inverter: {
    name: "反转结果",
    icon: ArrowRightLeft,
    description: "将成功与失败互换",
  },
  retry: {
    name: "失败重试",
    icon: RotateCw,
    description: "动作失败后重新尝试",
  },
  cooldown: {
    name: "冷却时间",
    icon: Hourglass,
    description: "暂时跳过重复触发",
  },
  force_success: {
    name: "忽略失败",
    icon: Check,
    description: "继续执行后续步骤",
  },
  condition: {
    name: "条件判断",
    icon: Filter,
    description: "根据输入选择分支",
  },
  agent: {
    name: "交给助手",
    icon: Bot,
    description: "选择处理这一步的助手",
  },
  skill: {
    name: operationNames.skill_run,
    icon: Blocks,
    description: "使用已启用的技能",
  },
  remind: {
    name: operationNames.notify_owner,
    icon: Bell,
    description: "把提醒发送到收件箱",
  },
  message: {
    name: operationNames.message_send,
    icon: MessageSquareText,
    description: "发到当前聊天，供助手后续参考。发送后助手保持待命。",
  },
  inject: {
    name: "补充资料",
    icon: FileInput,
    description: "为本轮对话提供资料",
  },
  ask: {
    name: "请求审批",
    icon: ShieldCheck,
    description: "等待你确认后再执行",
  },
  stop: {
    name: "停止执行",
    icon: CircleStop,
    description: "停止本次执行",
  },
  nothing: {
    name: "不执行操作",
    icon: CircleMinus,
    description: "直接返回成功",
  },
};

export type NodeKind = NodeKindDefinition & {
  category: NodeCategory;
  tone: string;
};

export const nodeKinds: Record<string, NodeKind> = Object.fromEntries(
  nodeTypeIds.map((type) => {
    const { category } = nodeSpecs[type];
    return [
      type,
      {
        ...definitions[type],
        category,
        tone: category === "action" ? type : category,
      },
    ];
  }),
);
