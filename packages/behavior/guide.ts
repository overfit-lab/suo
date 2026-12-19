import {
  actionsFor,
  branchNames,
  defaultParent,
  phaseNames,
} from "../contracts/behavior.ts";
import { conditionOperators } from "./evaluator.ts";

export const ruleGuide = {
  definition: {
    parent: "所属分支，可选值见 parents；省略时按 defaultParent",
    phase: "运行阶段，可选值见 phases",
    on: "事件名（见 events）；context 阶段固定为 message；before_action 为工具名",
    scope: {
      conversationId: "限定到某个聊天",
      workspaceId: "限定到某个项目",
    },
    order: "数字，越小越先",
    dedupeBy: ["用于去重的事实字段路径"],
    root: "节点树",
  },
  phases: actionsFor,
  phaseNames,
  parents: branchNames,
  defaultParent,
  nodes: {
    groups: {
      selector: "依次尝试子节点，第一个成功的生效",
      sequence: "依次执行子节点，全部成功才成功",
      parallel:
        "policy 为 all（默认）时全部成功，any 时任一成功，提前确定结果时停止其余子节点。collect 等待全部结束并收集执行错误。",
      timeout: "子节点超过 seconds 秒后停止并返回失败",
      retry: "失败时重试 count 次，仅一个子节点",
      cooldown: "seconds 秒冷却，仅一个子节点",
      inverter: "取反子节点结果，仅一个子节点",
      force_success: "子节点结果为 success 或 failure 时视为成功，仅一个子节点",
    },
    condition: {
      path: "事实路径，如 event.text",
      op: conditionOperators,
      value: "比较值；in 使用数组",
    },
    leaf: {
      remind: "发送提醒，template 支持 {{path}} 占位",
      agent:
        "交给助手。reason 可填工作要求，agent 可填 agent_list 中的助手标识，省略时跟随聊天或任务。助手和技能可填 output，后续节点通过 results.名称 读取结果。",
      skill: "调用程序技能，锁定 skillId 和 version",
      nothing: "结束并视为已处理",
      stop: "操作前拒绝本次操作。其他阶段默认停止本次执行，操作完成后同时停止发起操作的执行。target 填 branch 时仅结束当前规则。",
      inject: "注入上下文，template 或 memory（记忆地址数组）",
      ask: "请求用户审批",
    },
  },
};
