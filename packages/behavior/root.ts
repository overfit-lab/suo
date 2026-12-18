import { learningCapabilities } from "../contracts/policies.ts";
import type { Item } from "../contracts/index.ts";
import type { Store } from "../storage/index.ts";
import { branchNames, type Parent } from "../contracts/behavior.ts";
export type Entry = {
  id: string;
  title: string;
  description: string;
  phase: string;
  enabled: boolean;
  locked: boolean;
  fields?: string[];
  trigger?: string;
  rule?: Item;
};
export function rootOf(store: Store, rules = store.all("rule")) {
  const settings = store.get("bot_tree");
  const { execute } = learningCapabilities(store.prefs()["learning.mode"]);
  const entries = rules
    .sort(
      (a, b) =>
        a.spec.order - b.spec.order ||
        a.created - b.created ||
        a.id.localeCompare(b.id),
    )
    .map((rule) => ({
      id: rule.id,
      title: rule.title,
      description: rule.spec.on,
      phase: rule.spec.phase,
      enabled: rule.enabled && (execute || rule.spec.phase === "before_action"),
      locked: false,
      rule,
    }));
  const under = (parent: Parent) =>
    entries.filter(({ rule }) => rule.spec.parent === parent);
  const builtin = (
    id: string,
    title: string,
    description: string,
    phase: string,
    locked = false,
    fields?: string[],
  ): Entry => ({
    id,
    title,
    description,
    phase,
    enabled: locked || !settings?.disabled.includes(id),
    locked,
    fields,
  });
  const branch = (
    id: Exclude<Parent, "root">,
    type: "selector" | "parallel",
    head: Entry[],
    tail: Entry[] = [],
  ) => ({
    kind: "builtin" as const,
    id,
    title: branchNames[id],
    type,
    children: [...head, ...under(id), ...tail] as Entry[],
  });
  return {
    id: "root",
    title: "梭",
    type: "parallel",
    revision: settings?.revision ?? 0,
    children: [
      branch("safety", "parallel", [
        builtin(
          "native",
          "助手权限请求",
          "按聊天的权限模式处理，关闭后直接拒绝",
          "approval",
        ),
        builtin(
          "mcp",
          "外部工具调用",
          "按聊天的权限模式处理，关闭后直接拒绝",
          "approval",
        ),
      ]),
      branch("context_assembly", "parallel", [
        builtin(
          "base_context",
          "当前对话",
          "时间、引用与本次附件",
          "context",
          true,
          ["chat", "now", "timezone", "quote", "files"],
        ),
        builtin("history", "聊天记录", "近期消息与历史摘要", "context", false, [
          "history",
          "snapshot",
          "compact",
        ]),
        builtin(
          "topics",
          "相关话题",
          "话题进度与已做的决定",
          "context",
          false,
          ["topic", "topics", "comparison"],
        ),
        builtin(
          "memory",
          "个人记忆",
          "与当前请求相关的记忆",
          "context",
          false,
          ["memory"],
        ),
        builtin(
          "tasks",
          "待办事项",
          "任务进度与未完成的承诺",
          "context",
          false,
          ["tasks", "commitments"],
        ),
      ]),
      ...under("root").map((entry) => ({
        ...entry,
        kind: "custom" as const,
        type: entry.rule.spec.root.type as string,
      })),
      branch(
        "dispatch",
        "selector",
        [
          builtin(
            "clarify",
            "确认话题",
            "多个话题匹配时先询问你",
            "event",
            true,
          ),
        ],
        [
          {
            ...builtin(
              "agent_request",
              "执行自动化请求",
              "处理规则和其他聊天交来的请求",
              "event",
            ),
            trigger: "agent.requested",
          },
          builtin("default_notice", "显示提醒", "按约定送达提醒", "event"),
          {
            ...builtin(
              "skill_request",
              "协助处理技能异常",
              "技能需要判断时交给助手",
              "event",
            ),
            trigger: "skill.escalated",
          },
          {
            ...builtin(
              "task_request",
              "执行后台任务",
              "将已派遣的工作交给助手",
              "event",
            ),
            trigger: "task.dispatched",
          },
          {
            ...builtin(
              "intention_request",
              "主动跟进",
              "在约定条件满足时跟进",
              "event",
            ),
            trigger: "intention.due",
          },
          {
            ...builtin(
              "owner_message",
              "交给主助手",
              "未被规则处理的用户消息",
              "event",
            ),
            trigger: "message.received",
          },
        ],
      ),
      branch("self_maintenance", "parallel", [
        builtin(
          "expire",
          "清理超时审批",
          "过期的请求自动拒绝",
          "maintenance",
          true,
        ),
      ]),
    ],
  };
}
