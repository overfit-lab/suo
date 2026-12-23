import { operationIds, type Operation } from "./operations.ts";
import {
  actionIds,
  actionsFor,
  allowedNodeTypes,
  approvalActions,
  branchIds,
  branches,
  defaultChildType,
  editableNodeFields,
  isNodeCategory,
  isNodeFieldAllowed,
  isNodeType,
  modifiers,
  nodeAllowedInPhase,
  nodeDefaults,
  nodeFieldLimits,
  nodeSpecs,
  nodeTypeFields,
  nodeTypeIds,
  phaseActions,
  phaseIds,
  triggerPhaseIds,
  type ActionId,
  type NodeCategory,
  type NodeSpec,
  type NodeType,
  type Parent,
  type Phase,
  type TriggerPhase,
} from "./nodes.ts";
export { operationIds, type Operation } from "./operations.ts";
export {
  actionIds,
  actionsFor,
  allowedNodeTypes,
  approvalActions,
  branchIds,
  branches,
  defaultChildType,
  editableNodeFields,
  isNodeCategory,
  isNodeFieldAllowed,
  isNodeType,
  modifiers,
  nodeAllowedInPhase,
  nodeDefaults,
  nodeFieldLimits,
  nodeSpecs,
  nodeTypeFields,
  nodeTypeIds,
  phaseActions,
  phaseIds,
  triggerPhaseIds,
  type ActionId,
  type NodeCategory,
  type NodeSpec,
  type NodeType,
  type Parent,
  type Phase,
  type TriggerPhase,
};

export const defaultParent: Record<Phase, Exclude<Parent, "root">> = {
  event: "dispatch",
  context: "context_assembly",
  before_action: "safety",
  after_action: "self_maintenance",
};
export const defaultOnForPhase: Record<Phase, string> = {
  event: "message.received",
  context: "message",
  before_action: "create_task",
  after_action: "create_task",
};
export function parentsFor(phase: Phase): Parent[] {
  return [
    "root",
    defaultParent[phase],
    ...(phase === "event" ? ["self_maintenance" as const] : []),
  ];
}

export const stopTargetIds = ["run", "branch"] as const;
export type StopTarget = (typeof stopTargetIds)[number];

export const conversationListIds = [
  "task",
  "commitment",
  "schedule",
  "rule",
  "skill",
] as const;
export type ConversationList = (typeof conversationListIds)[number];

export const eventIds = [
  "clock.tick",
  "message.received",
  "schedule.due",
  "project.changed",
  "project.check_failed",
  "agent.requested",
  "conversation.replied",
  "task.dispatched",
  "task.completed",
  "task.waiting_input",
  "task.failed",
  "task.budget_exhausted",
  "task.cost_exhausted",
  "task.wall_time_exhausted",
  "task.needs_review",
  "task.cancelled",
  "action.completed",
  "action.needs_review",
  "action.cancelled",
  "action.failed",
  "action.denied",
  "intention.due",
  "memory.confirmed",
  "approval.created",
  "approval.expired",
  "skill.failed",
  "skill.escalated",
  "feed.new_item",
  "email.message",
  "message",
] as const;
export type EventKind = (typeof eventIds)[number];

export const contextKindIds = [
  "conversation",
  "automation",
  "worker",
  "delegate",
] as const;
export type ContextKind = (typeof contextKindIds)[number];

export const approvalTypeIds = ["native", "mcp"] as const;
export type ApprovalType = (typeof approvalTypeIds)[number];

const idSets = {
  branch: new Set<string>(branchIds),
  phase: new Set<string>(phaseIds),
  stopTarget: new Set<string>(stopTargetIds),
  conversationList: new Set<string>(conversationListIds),
  operation: new Set<string>(operationIds),
  event: new Set<string>(eventIds),
  approvalType: new Set<string>(approvalTypeIds),
};
export const isBranchId = (id: string): id is Parent => idSets.branch.has(id);
export const isPhaseId = (id: string): id is Phase => idSets.phase.has(id);
export const isStopTargetId = (id: string): id is StopTarget =>
  idSets.stopTarget.has(id);
export const isConversationListId = (id: string): id is ConversationList =>
  idSets.conversationList.has(id);
export const isOperationId = (id: string): id is Operation =>
  idSets.operation.has(id);
export const isEventId = (id: string): id is EventKind => idSets.event.has(id);
export const isApprovalTypeId = (id: string): id is ApprovalType =>
  idSets.approvalType.has(id);

const triggerPhases = new Set<string>([...phaseIds, "approval"]);
export const isTriggerPhase = (id: string): id is TriggerPhase =>
  triggerPhases.has(id);

const eventNamespaces = new Set(
  eventIds.map((id) => id.split(".")[0].toLowerCase()),
);
const customEventPattern = /^[A-Za-z][\w.:-]{0,99}$/;

/** Built-in event namespaces stay closed so typos cannot become custom events. */
export function isCustomEventName(id: string): boolean {
  if (isEventId(id)) return false;
  const namespace = id.split(".")[0].toLowerCase();
  return customEventPattern.test(id) && !eventNamespaces.has(namespace);
}

export function isTriggerForPhase(
  phase: TriggerPhase,
  on: string,
): boolean {
  if (phase === "context") return on === "message";
  if (phase === "event")
    return on !== "message" && (isEventId(on) || isCustomEventName(on));
  if (phase === "before_action" || phase === "after_action")
    return isOperationId(on);
  return isApprovalTypeId(on);
}
