import type { Parent } from "../contracts/behavior.ts";
import type { LearningNode } from "../contracts/learning.ts";
import type { BuiltinSkill, Guard, Provider } from "../contracts/tree.ts";
import type { Entry } from "./root.ts";

const eq = (path: string, value: unknown = true): Guard => ({
  path,
  op: "eq",
  value,
});
const oneOf = (path: string, value: string[]): Guard => ({
  path,
  op: "in",
  value,
});
const all = (...conditions: Guard[]): Guard => ({ all: conditions });
const any = (...conditions: Guard[]): Guard => ({ any: conditions });
const atLeast = (path: string, threshold: string | number): Guard => ({
  path,
  op: "gte",
  ...(typeof threshold === "string"
    ? { ref: threshold }
    : { value: threshold }),
});

function node(id: string, type: string, details: Partial<Entry> = {}): Entry {
  const locked = details.locked ?? details.invariant === "hard";
  return {
    id,
    type,
    enabled: true,
    description: "",
    invariant: locked ? "hard" : "soft",
    ...details,
    ...(locked ? { locked: true } : {}),
  };
}

function group(
  id: Parent,
  type: string,
  customStart: number,
  children: Entry[],
  details: Partial<Entry> = {},
): Entry {
  const locked = details.locked ?? true;
  return node(id, type, {
    mount: id,
    locked,
    invariant: locked ? "hard" : "soft",
    customStart,
    children,
    ...(type === "parallel" ? { policy: "collect" } : {}),
    ...details,
  });
}

function inject(
  id: string,
  providers: Provider[],
  description: string,
  details: Partial<Entry> = {},
) {
  return node(id, "inject", {
    description,
    providers,
    ...details,
  });
}

function agent(
  id: string,
  description: string,
  on?: string,
  when?: Guard,
  phase: string | undefined = "event",
  details: Partial<Entry> = {},
) {
  return node(id, "agent", { description, on, when, phase, ...details });
}

function builtinSkill(
  id: string,
  builtin: BuiltinSkill,
  details: Partial<Entry> = {},
) {
  return node(id, "skill", { builtin, ...details });
}

const learningDescriptions: Record<LearningNode, string> = {
  experience_curation: "在本地归整新经历，汇总操作结果",
  memory_consolidation: "对话停顿或上下文压缩归档前，提取并更新长期记忆",
  skill_extraction: "完成实质任务、多步工具操作或技能受挫后，总结与修复可复用技能",
  tree_evolution: "全局空闲时跨对话复盘，演化行为树习惯与规则",
  distill: "演化过程中，把多次成功的技能调用沉淀为规则",
};

function learn(id: LearningNode, when?: Guard) {
  return builtinSkill(id, id, {
    description: learningDescriptions[id],
    when,
    phase: "event",
    on: "clock.tick",
  });
}

const autonomous = all(eq("proactive", "on"), eq("canWake"));
const idle = all(eq("learning.chatBusy", false), eq("pendingWork", false));

export function learningBranch() {
  return node("learning_evolution", "selector", {
    failOnError: true,
    phase: "event",
    on: "clock.tick",
    description: "按各自节奏归整经历、总结记忆、总结技能并演化行为树",
    requires: eq("learning.allowed"),
    when: idle,
    children: [
      learn(
        "experience_curation",
        all(
          atLeast("learning.uncurated", 6),
          atLeast("learning.sinceCuration", 60),
        ),
      ),
      {
        ...learn(
          "memory_consolidation",
          any(
            eq("learning.preLossPending"),
            all(
              atLeast("learning.quietSeconds", 300),
              any(
                atLeast("learning.reviewTurns", "limits.reviewTurns"),
                eq("learning.reviewSubstantive"),
                atLeast("learning.memories", "limits.memories"),
                all(
                  atLeast("learning.memories", 1),
                  atLeast("learning.pressure", "limits.pressure"),
                ),
              ),
            ),
          ),
        ),
        requires: all(
          autonomous,
          eq("learning.pendingReview"),
          eq("learning.reviewAvailable"),
        ),
      },
      {
        ...learn(
          "skill_extraction",
          all(
            eq("busy", false),
            atLeast("learning.quietSeconds", 300),
            any(
              atLeast("learning.skillTasks", 1),
              atLeast("learning.skillActions", "limits.skillActions"),
              atLeast("learning.skillIssues", 1),
            ),
          ),
        ),
        requires: all(autonomous, eq("learning.skillAvailable")),
      },
      node("consolidation", "sequence", {
        description: "全局空闲时跨对话演化行为树并提炼规则",
        requires: all(autonomous, eq("learning.evolutionAvailable")),
        when: all(
          eq("busy", false),
          atLeast("learning.idleSeconds", 1800),
          atLeast("learning.sinceTreeEvolution", 43200),
        ),
        children: [
          learn(
            "tree_evolution",
            any(
              atLeast("learning.globalTurns", "limits.turns"),
              atLeast("learning.globalTasks", 3),
              atLeast("learning.frictionCount", 2),
            ),
          ),
          {
            ...learn("distill"),
            optional: true,
            lockedPosition: true,
          },
        ],
      }),
    ],
  });
}

export function eventDelivery() {
  const reminder: Guard = { path: "event.notice", op: "exists" };
  const message: Guard = { path: "event.chatMessage", op: "exists" };
  const report: Guard = { path: "event.taskReport", op: "exists" };
  return node("default_notice", "parallel", {
    phase: "event",
    policy: "collect",
    when: any(reminder, message, report),
    description: "按事件内容发送提醒、消息或交由助手汇报。",
    children: [
      node("event_reminder", "remind", {
        when: reminder,
        titleTemplate: "{{event.notice.title}}",
        template: "{{event.notice.body}}",
        description: "把事件提醒发送到收件箱。",
      }),
      node("event_message", "message", {
        when: message,
        template: "{{event.chatMessage}}",
        description: "把事件消息发送到当前聊天。",
      }),
      agent(
        "task_report",
        "任务完成或需要补充信息时跟进",
        undefined,
        report,
        undefined,
      ),
    ],
  });
}

export function contextChildren(): Entry[] {
  const privateConversation = eq("conversation.visibility", "private");
  return [
    inject(
      "personal_context",
      ["memory", "skills", "tasks", "profile"],
      "私聊场景注入个人记忆、可用技能、任务与用户背景，共享聊天和后台任务自动隔离",
      {
        when: all(
          oneOf("context.kind", ["conversation", "automation"]),
          privateConversation,
        ),
      },
    ),
    inject("wake_context", ["schedule"], "自主唤醒时叠加近期日程与待跟进计划", {
      when: all(eq("context.kind", "automation"), privateConversation),
    }),
    node("plan_context", "inject", {
      when: eq("conversation.permission", "plan"),
      template:
        "当前处于只读规划模式：先查阅现有资料、分析方案并明确步骤，仅做读取与查询。",
      description: "只读规划模式下的工作指引",
    }),
  ];
}

export function seed() {
  return group(
    "root",
    "parallel",
    2,
    [
      group(
        "safety",
        "parallel",
        2,
        [
          ...["native", "mcp"].map((on) =>
            node(on, "ask", {
              phase: "approval",
              on,
              description: "按聊天权限模式处理，停用时拒绝",
              lockedPosition: true,
            }),
          ),
        ],
        { priority: 1 },
      ),
      group("context_assembly", "parallel", 3, contextChildren(), {
        phase: "context",
        priority: 1,
      }),
      group(
        "dispatch",
        "selector",
        0,
        [
          agent(
            "agent_request",
            "处理来自规则和其他聊天的请求",
            "agent.requested",
          ),
          agent(
            "schedule_task",
            "定时执行类日程到点时交由助手处理",
            "schedule.due",
            eq("event.scheduleKind", "task"),
            "event",
            {
              requires: eq("conversation.archived", false),
            },
          ),
          eventDelivery(),
          agent("skill_request", "技能需要判断时交给助手", "skill.escalated"),
          agent("task_request", "把分派的工作交给助手", "task.dispatched"),
          agent("owner_message", "规则未处理的用户消息", "message.received"),
          agent(
            "intention_request",
            "约定条件满足且处于跟进时段时跟进",
            "intention.due",
            eq("quiet", false),
            "event",
            {
              requires: all(
                autonomous,
                eq("projectCanFollow"),
                eq("conversation.archived", false),
              ),
            },
          ),
        ],
        { priority: 2, locked: false, lockedPosition: true },
      ),
      group(
        "self_maintenance",
        "parallel",
        2,
        [
          learningBranch(),
        ],
        {
          priority: 3,
          locked: false,
          lockedPosition: true,
        },
      ),
    ],
    {
      arbitrate: true,
    },
  );
}

function collectIds(entry: Entry, out = new Set<string>()) {
  out.add(entry.id);
  for (const child of entry.children ?? []) collectIds(child, out);
  return out;
}
export const seedNodeIds: ReadonlySet<string> = collectIds(seed());
// Built-in nodes dropped from earlier releases; stored trees remove them on start.
export const retiredSeedNodeIds: ReadonlySet<string> = new Set([
  "approval_waiting",
  "feed_delivery",
  "email_delivery",
]);
