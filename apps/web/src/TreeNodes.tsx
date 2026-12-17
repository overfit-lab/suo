import { branches, modifiers } from "../../../packages/contracts/behavior";
export { branches, modifiers };
import {
  NativeSelect,
  NativeSelectOption,
} from "./components/ui/native-select";
import { Label } from "./components/ui/label";
import { Checkbox } from "./components/ui/checkbox";
import { Textarea } from "./components/ui/textarea";
import { Input } from "./components/ui/input";
import {
  Bell,
  Blocks,
  ArrowRight,
  GitFork,
  ArrowRightLeft,
  CircleStop,
  CheckCheck,
  Clock3,
  Filter,
  Layers,
  RefreshCw,
  MessageSquareText,
  Sparkles,
  CircleMinus,
  type LucideIcon,
} from "lucide-react";
import type { Node } from "../../../packages/behavior/index.ts";
import { type Item } from "./api";
export const kinds: Record<string, [string, LucideIcon, string]> = {
  selector: ["择一执行", GitFork, "依次尝试，首个成功即结束"],
  sequence: ["顺序执行", ArrowRight, "依次执行，任一步失败即结束"],
  parallel: ["并行判断", Layers, "检查所有分支"],
  inverter: ["反转结果", ArrowRightLeft, "将成功与失败互换"],
  retry: ["失败重试", RefreshCw, "动作失败后重新尝试"],
  cooldown: ["冷却时间", Clock3, "暂时跳过重复触发"],
  force_success: ["忽略失败", CheckCheck, "继续执行后续步骤"],
  condition: ["条件判断", Filter, "根据输入选择分支"],
  remind: ["发送提醒", Bell, "发送到当前聊天和收件箱"],
  wake: ["交给助手", Sparkles, "请助手跟进，外部助手会转到收件箱"],
  inject: ["补充资料", MessageSquareText, "为本轮对话提供资料"],
  skill: ["运行技能", Blocks, "使用已保存的技能版本"],
  ask: ["请求审批", CheckCheck, "等待你确认后再执行"],
  stop: ["停止执行", CircleStop, "中止操作"],
  nothing: ["不执行操作", CircleMinus, "直接返回成功"],
};
export const operations: Record<string, string> = {
  eq: "等于",
  ne: "不等于",
  contains: "包含",
  in: "属于",
  exists: "存在",
  gt: "大于",
  lt: "小于",
  gte: "至少",
  lte: "至多",
};
export const fields: Record<string, string> = {
  quiet: "处于免打扰时段",
  remaining: "剩余自动唤醒次数",
  pendingTasks: "等待补充的任务数",
  activeIntentions: "待跟进事项数",
  "event.conflict": "日程冲突",
  "event.text": "消息内容",
  "event.title": "标题",
  "event.source": "消息来源",
  "action.name": "操作名称",
  "action.status": "操作状态",
  busy: "助手忙碌",
};
export const states: Record<string, string> = {
  success: "通过",
  failure: "未通过",
  unknown: "缺少信息",
};
export const options = (dict: Record<string, string>) =>
  Object.entries(dict).map(([value, label]) => (
    <NativeSelectOption key={value} value={value}>
      {label}
    </NativeSelectOption>
  ));
export const stringify = (value: any) =>
  value === true ? "是" : value === false ? "否" : String(value ?? "");
export function summary(node: Node, skills: Item[]) {
  switch (node.type) {
    case "condition":
      return `${fields[node.path] || node.path} ${operations[node.op]} ${node.op === "exists" ? "" : stringify(node.value)}`;
    case "parallel":
      return node.policy === "all" ? "全部通过" : "至少一个通过";
    case "retry":
      return `最多 ${node.count || 1} 次`;
    case "cooldown":
      return `${node.seconds || 60} 秒`;
    case "skill":
      return (
        skills.find((skill) => skill.id === node.skillId)?.title || "选择技能"
      );
    default:
      return String(
        node.template || node.reason || kinds[node.type][2],
      ).replace(
        /{{(event\.title|event\.text)}}/g,
        (_, key) => `「${fields[key]}」`,
      );
  }
}
export function createNode(type: string, phase: string, previous?: Node): Node {
  const defaults: Record<string, object> = {
    condition: {
      path: phase.includes("action") ? "action.name" : "event.text",
      op: "contains",
      value: "",
    },
    remind: { template: "" },
    inject: { template: "" },
    wake: { reason: "" },
    parallel: { policy: "all" },
    cooldown: { seconds: 60 },
    retry: { count: 1 },
  };
  const node: Node = { type, ...defaults[type] };
  if (branches.includes(type) || modifiers.includes(type))
    node.children = previous
      ? branches.includes(type) && branches.includes(previous.type)
        ? previous.children
        : [previous]
      : [createNode("condition", phase)];
  return node;
}
export const startZoom = () => (window.innerWidth < 820 ? 85 : 100);
export const at = (root: Node, path: number[]) =>
  path.reduce((parent, index) => parent.children![index], root);
export const keyOf = (path: number[]) => ["root", ...path].join(".");
export type Preview = {
  trace: { path: string; status: string }[];
  status: string;
  plan: Node[];
};
export function NodeFields({
  node,
  skills,
  patch,
}: {
  node: Node;
  skills: Item[];
  patch: (changes: Record<string, unknown>) => void;
}) {
  switch (node.type) {
    case "condition":
      return (
        <>
          <Label>
            判断字段
            <NativeSelect
              value={fields[node.path] ? node.path : ""}
              onChange={(event) =>
                patch({
                  path: event.target.value,
                  value:
                    node.op === "in"
                      ? []
                      : ["event.conflict", "busy", "quiet"].includes(
                            event.target.value,
                          )
                        ? true
                        : [
                              "pendingTasks",
                              "remaining",
                              "activeIntentions",
                            ].includes(event.target.value)
                          ? 0
                          : "",
                })
              }
            >
              {options(fields)}
              <NativeSelectOption value="">自定义字段</NativeSelectOption>
            </NativeSelect>
          </Label>
          {!fields[node.path] && (
            <Input
              aria-label="字段路径"
              value={node.path}
              onChange={(event) => patch({ path: event.target.value })}
            />
          )}
          <Label>
            判断方式
            <NativeSelect
              value={node.op}
              onChange={(event) =>
                patch({
                  op: event.target.value,
                  value:
                    event.target.value === "in"
                      ? []
                      : Array.isArray(node.value)
                        ? ""
                        : node.value,
                })
              }
            >
              {options(operations)}
            </NativeSelect>
          </Label>
          {node.op !== "exists" &&
            (node.op === "in" ? (
              <Label>
                备选值，用逗号分隔
                <Input
                  value={Array.isArray(node.value) ? node.value.join(",") : ""}
                  onChange={(event) =>
                    patch({ value: event.target.value.split(/[,，]/) })
                  }
                />
              </Label>
            ) : (
              <>
                <Label>
                  值类型
                  <NativeSelect
                    value={typeof node.value}
                    onChange={(event) =>
                      patch({
                        value:
                          event.target.value === "number"
                            ? 0
                            : event.target.value === "boolean"
                              ? true
                              : "",
                      })
                    }
                  >
                    <NativeSelectOption value="string">文字</NativeSelectOption>
                    <NativeSelectOption value="number">数字</NativeSelectOption>
                    <NativeSelectOption value="boolean">
                      是或否
                    </NativeSelectOption>
                  </NativeSelect>
                </Label>
                <Label>
                  比较值
                  {typeof node.value === "boolean" ? (
                    <NativeSelect
                      value={String(node.value)}
                      onChange={(event) =>
                        patch({ value: event.target.value === "true" })
                      }
                    >
                      <NativeSelectOption value="true">是</NativeSelectOption>
                      <NativeSelectOption value="false">否</NativeSelectOption>
                    </NativeSelect>
                  ) : (
                    <Input
                      type={typeof node.value === "number" ? "number" : "text"}
                      value={node.value ?? ""}
                      onChange={(event) =>
                        patch({
                          value:
                            typeof node.value === "number"
                              ? Number(event.target.value)
                              : event.target.value,
                        })
                      }
                    />
                  )}
                </Label>
              </>
            ))}
        </>
      );
    case "parallel":
      return (
        <Label>
          通过条件
          <NativeSelect
            value={node.policy || "any"}
            onChange={(event) => patch({ policy: event.target.value })}
          >
            <NativeSelectOption value="any">至少一个通过</NativeSelectOption>
            <NativeSelectOption value="all">全部通过</NativeSelectOption>
          </NativeSelect>
        </Label>
      );
    case "retry":
    case "cooldown": {
      const retry = node.type === "retry",
        key = retry ? "count" : "seconds";
      return (
        <Label>
          {retry ? "重试次数" : "冷却秒数"}
          <Input
            type="number"
            min={1}
            max={retry ? 3 : undefined}
            value={node[key] ?? (retry ? 1 : 60)}
            onChange={(event) =>
              patch({
                [key]: Math.max(
                  1,
                  Math.min(
                    retry ? 3 : Infinity,
                    Math.floor(Number(event.target.value)),
                  ),
                ),
              })
            }
          />
        </Label>
      );
    }
    case "skill":
      return (
        <>
          <Label>
            技能
            <NativeSelect
              value={node.skillId || ""}
              onChange={(event) => {
                const skill = skills.find(
                  (item) => item.id === event.target.value,
                )!;
                patch({ skillId: skill.id, version: skill.version });
              }}
            >
              <NativeSelectOption disabled value="">
                请选择技能
              </NativeSelectOption>
              {skills.map((skill) => (
                <NativeSelectOption key={skill.id} value={skill.id}>
                  {skill.title} · 版本 {skill.version}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </Label>
          <p>使用程序技能的规则仅在技能所属聊天生效。</p>
          {!skills.length && <p>在自动化页面启用技能后即可选择。</p>}
          <Label>
            <Checkbox
              checked={node.each === "event.rows"}
              onCheckedChange={(checked) =>
                patch({ each: checked === true ? "event.rows" : undefined })
              }
            />
            逐行处理表格
          </Label>
        </>
      );
    case "inject":
    case "remind":
    case "wake": {
      const key = node.type === "wake" ? "reason" : "template";
      return (
        <Label>
          {node.type === "wake"
            ? "交给助手的要求"
            : node.type === "inject"
              ? "补充资料"
              : "提醒内容"}
          <Textarea
            rows={3}
            value={node[key] || ""}
            onChange={(event) => patch({ [key]: event.target.value })}
          />
        </Label>
      );
    }
    default:
      return null;
  }
}
