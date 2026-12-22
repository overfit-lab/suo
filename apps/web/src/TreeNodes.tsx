import type { Limits } from "../../../packages/contracts/learning";
import { stopTargetNames } from "./treeNames";
import {
  fields,
  describeGuard,
  type ConditionResources,
} from "./treeConditions";
import {
  branches,
  modifiers,
  actionsFor,
  stopTargetIds,
  type Phase,
} from "../../../packages/contracts/behavior";
export { branches, modifiers };
import {
  NativeSelect,
  NativeSelectOption,
} from "./components/ui/native-select";
import { Label } from "./components/ui/label";
import { Textarea } from "./components/ui/textarea";
import { Input } from "./components/ui/input";
import { nodeKinds } from "./treeKinds";
import type { Node } from "../../../packages/behavior/index.ts";
import { type Item } from "./api";
import { describeSkillBinding, formatSkillSummary } from "./treeSkillBinding";
import { AgentField, agentTitle } from "./AgentField";
import { ConditionLeafEditor } from "./TreeConditionLeaf";
export function nodeTypes(phase: Phase) {
  return Object.fromEntries(
    [...branches, ...modifiers, "condition", ...actionsFor[phase]].map(
      (type) => [type, nodeKinds[type].name],
    ),
  );
}
export const states: Record<string, string> = {
  cancelled: "已停止",
  success: "通过",
  failure: "未通过",
  unknown: "缺少信息",
};
export const options = (
  names: Record<string, string>,
  ids: readonly string[] = Object.keys(names),
) =>
  ids.map((value) => (
    <NativeSelectOption key={value} value={value}>
      {names[value] ?? value}
    </NativeSelectOption>
  ));
export function summary(
  node: Node,
  skills: Item[],
  limits: Limits,
  resources?: ConditionResources,
) {
  if (node.type === "stop" && node.target === "branch")
    return stopTargetNames.branch;
  if (node.type === "agent" && node.agent)
    return [agentTitle(node.agent), node.model, node.effort, node.reason]
      .filter(Boolean)
      .join(" · ");
  switch (node.type) {
    case "condition":
      return describeGuard(
        {
          path: node.path,
          op: node.op,
          value: node.value,
          ref: node.ref,
        },
        limits,
        resources,
      );
    case "parallel":
      return node.policy === "any"
        ? "至少一个通过"
        : node.policy === "collect"
          ? "等待全部结束"
          : "全部通过";
    case "retry":
      return `最多 ${node.count ?? 1} 次`;
    case "timeout":
    case "cooldown":
      return `${node.seconds || 60} 秒`;
    case "skill":
      return formatSkillSummary(node, skills);
    default:
      return String(
        node.template || node.reason || nodeKinds[node.type].description,
      ).replace(
        /{{(event\.title|event\.text)}}/g,
        (_, key) => `「${fields[key]}」`,
      );
  }
}
export function createNode(
  type: string,
  phase: string,
  previous?: Node,
  trigger?: string,
): Node {
  const conditionDefault =
    trigger === "schedule.due"
      ? { path: "event.scheduleId", op: "eq", value: "" }
      : trigger === "clock.tick"
        ? { path: "busy", op: "eq", value: false }
        : phase.includes("action")
          ? { path: "action.name", op: "eq", value: "" }
          : { path: "event.text", op: "contains", value: "" };
  const defaults: Record<string, object> = {
    condition: conditionDefault,
    remind: { template: "" },
    message: { template: "" },
    inject: { template: "" },
    agent: { reason: "" },
    parallel: { policy: "all" },
    cooldown: { seconds: 60 },
    timeout: { seconds: 60 },
    retry: { count: 1 },
  };
  const node: Node = { type, ...defaults[type] };
  if (branches.includes(type) || modifiers.includes(type))
    node.children = previous
      ? branches.includes(type) && branches.includes(previous.type)
        ? previous.children
        : [previous]
      : [createNode("condition", phase, undefined, trigger)];
  return node;
}
export function NodeFields({
  node,
  phase,
  trigger,
  skills,
  resources,
  patch,
  hideAgent = false,
}: {
  node: Node;
  phase: string;
  trigger: string;
  skills: Item[];
  resources?: ConditionResources;
  patch: (changes: Record<string, unknown>) => void;
  hideAgent?: boolean;
}) {
  const output = (
    <details className="bt-disclosure" open={!!node.output}>
      <summary>保存输出供后续步骤引用</summary>
      <Label>
        结果名称
        <Input
          placeholder="如 summary"
          value={node.output ?? ""}
          onValueChange={(nextValue) =>
            patch({ output: nextValue || undefined })
          }
        />
        {node.output && <small>{`引用方式 {{results.${node.output}}}`}</small>}
      </Label>
    </details>
  );
  switch (node.type) {
    case "stop":
      return phase === "before_action" ? (
        <p>拒绝这次操作。</p>
      ) : (
        <>
          <Label>
            停止范围
            <NativeSelect
              value={node.target ?? "run"}
              onChange={(event) => patch({ target: event.target.value })}
            >
              {options(stopTargetNames, stopTargetIds)}
            </NativeSelect>
          </Label>
          <p>
            {node.target === "branch"
              ? "结束当前分支，其他分支继续执行。"
              : phase === "after_action"
                ? "停止发起该操作的回复或任务，保留已经完成的操作。"
                : "停止本次事件触发的所有分支，其他回复和任务继续运行。"}
          </p>
        </>
      );
    case "condition":
      return (
        <ConditionLeafEditor
          standalone
          value={{
            path: node.path ?? "",
            op: node.op ?? "eq",
            value: node.value,
            ref: node.ref,
          }}
          resources={resources}
          change={(next) =>
            patch({
              path: next.path,
              op: next.op,
              value: next.value,
              ref: next.ref,
            })
          }
        />
      );
    case "parallel":
      return (
        <Label>
          通过条件
          <NativeSelect
            value={node.policy || "all"}
            onChange={(event) => patch({ policy: event.target.value })}
          >
            <NativeSelectOption value="any">至少一个通过</NativeSelectOption>
            <NativeSelectOption value="all">全部通过</NativeSelectOption>
            <NativeSelectOption value="collect">
              等待全部结束
            </NativeSelectOption>
          </NativeSelect>
        </Label>
      );
    case "retry":
    case "timeout":
    case "cooldown": {
      const retry = node.type === "retry",
        key = retry ? "count" : "seconds";
      return (
        <Label>
          {retry
            ? "重试次数"
            : node.type === "timeout"
              ? "限时秒数"
              : "冷却秒数"}
          <Input
            type="number"
            min={1}
            max={retry ? 3 : undefined}
            value={String(node[key] ?? (retry ? 1 : 60))}
            onValueChange={(nextValue) =>
              patch({
                [key]: Math.max(
                  1,
                  Math.min(retry ? 3 : Infinity, Math.floor(Number(nextValue))),
                ),
              })
            }
          />
        </Label>
      );
    }
    case "skill": {
      const { value, selectable, bound, unavailable } = describeSkillBinding(
        node,
        skills,
      );
      return (
        <>
          {output}
          <Label>
            技能
            <NativeSelect
              value={value}
              onChange={(event) => {
                const next = event.target.value;
                if (next) patch({ skillId: next, version: undefined });
              }}
            >
              <NativeSelectOption disabled value="">
                请选择技能
              </NativeSelectOption>
              {unavailable && (
                <NativeSelectOption disabled value={value}>
                  {bound ? `${bound.title}（未启用）` : "原技能（不可用）"}
                </NativeSelectOption>
              )}
              {selectable.map((skill) => (
                <NativeSelectOption key={skill.skillId} value={skill.skillId}>
                  {skill.title}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </Label>
          {unavailable && (
            <p role="alert">
              {bound
                ? `技能「${bound.title}」当前未启用任何版本，请先在技能页启用一个版本。`
                : "当前绑定的技能不可用，请重新选择已启用的技能并保存。"}
            </p>
          )}
          <p>运行时自动执行该技能当前启用的版本。</p>
          {!selectable.length && <p>在左侧「技能」启用技能后即可选择。</p>}
        </>
      );
    }
    case "inject":
    case "remind":
    case "message":
    case "agent": {
      const key = node.type === "agent" ? "reason" : "template";
      return (
        <>
          {node.type === "agent" && !hideAgent && (
            <Label>
              执行助手
              <AgentField
                title="执行助手"
                trigger={trigger}
                value={node.agent}
                model={node.model}
                effort={node.effort}
                change={(next) => patch(next)}
              />
            </Label>
          )}
          {node.type === "remind" && (
            <Label>
              提醒标题（选填）
              <Input
                value={node.titleTemplate ?? ""}
                placeholder="默认使用规则名称"
                onValueChange={(titleTemplate) =>
                  patch({ titleTemplate: titleTemplate || undefined })
                }
              />
            </Label>
          )}
          <Label>
            {
              {
                agent: "交给助手的要求",
                inject: "补充资料",
                remind: "提醒内容",
                message: "消息内容",
              }[node.type]
            }
            <Textarea
              rows={3}
              value={node[key] || ""}
              onValueChange={(nextValue) => patch({ [key]: nextValue })}
            />
          </Label>
          {node.type === "agent" && output}
        </>
      );
    }
    default:
      return null;
  }
}
