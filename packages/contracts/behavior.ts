export const branchIds = [
  "root",
  "safety",
  "context_assembly",
  "dispatch",
  "self_maintenance",
] as const;
export type Parent = (typeof branchIds)[number];

export const phaseIds = [
  "event",
  "context",
  "before_action",
  "after_action",
] as const;
export type Phase = (typeof phaseIds)[number];

export const defaultParent: Record<Phase, Exclude<Parent, "root">> = {
  event: "dispatch",
  context: "context_assembly",
  before_action: "safety",
  after_action: "self_maintenance",
};
export const defaultOnForPhase: Record<Phase, string> = {
  event: "message.received",
  context: "message",
  before_action: "task_create",
  after_action: "task_create",
};
export function parentsFor(phase: Phase): Parent[] {
  return [
    "root",
    defaultParent[phase],
    ...(phase === "event" ? ["self_maintenance" as const] : []),
  ];
}

export const branches = ["selector", "sequence", "parallel"];
export const modifiers = [
  "retry",
  "cooldown",
  "timeout",
  "inverter",
  "force_success",
];

export const stopTargetIds = ["run", "branch"] as const;
export type StopTarget = (typeof stopTargetIds)[number];

const effects = ["remind", "message", "agent", "skill", "nothing", "stop"];
export const actionsFor: Record<Phase, string[]> = {
  event: effects,
  context: ["inject"],
  before_action: ["ask", "stop", "nothing"],
  after_action: effects,
};

export const conversationListIds = [
  "task",
  "commitment",
  "schedule",
  "rule",
  "skill",
] as const;
export type ConversationList = (typeof conversationListIds)[number];

const conversationOperationIds = conversationListIds.flatMap(
  (kind) => [`${kind}_list`, `${kind}_get`] as const,
);

export const operationIds = [
  ...conversationOperationIds,
  "chat_list",
  "chat_get",
  "project_list",
  "project_get",
  "agent_list",
  "intention_list",
  "history_search",
  "message_get",
  "memory_search",
  "memory_get",
  "memory_propose",
  "time_get",
  "status_get",
  "artifact_get",
  "artifact_create",
  "schedule_create",
  "schedule_cancel",
  "schedule_outcome",
  "delegate",
  "review",
  "wait_agents",
  "send_agent",
  "cancel_agent",
  "note_parent",
  "schedule_update",
  "task_update",
  "task_cancel",
  "intention_create",
  "intention_cancel",
  "chat_open",
  "chat_note",
  "chat_send",
  "commitment_set",
  "commitment_close",
  "tree_get",
  "rule_simulate",
  "skill_check",
  "skill_test",
  "skill_remove",
  "skill_learn",
  "agent_spawn",
  "agent_send",
  "agent_status",
  "progress_report",
  "input_request",
  "result_submit",
  "task_create",
  "agent_run",
  "skill_run",
  "notify_owner",
  "message_send",
  "tree_evolve",
  "tree_edit",
  "tree_set_agent",
  "tree_set_learning",
  "tree_remove",
  "read",
  "write",
  "edit",
  "ls",
  "find",
  "grep",
  "code_mode",
  "bash",
  "process",
  "tool_search",
  "web_fetch",
  "web_search",
  "browser",
  "feed_subscribe",
  "feed_unsubscribe",
  "feed_list",
  "feed_read",
  "feed_read_article",
  "feed_poll",
  "email_list_folders",
  "email_search",
  "email_read",
  "email_mark_read",
  "email_move_folder",
  "email_create_draft",
  "email_send",
  "workspace_guide",
  "workspace_skill",
] as const;
export type Operation = (typeof operationIds)[number];

export const eventIds = [
  "clock.tick",
  "message.received",
  "schedule.due",
  "project.changed",
  "project.check_failed",
  "agent.requested",
  "chat.replied",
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
  "chat",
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
