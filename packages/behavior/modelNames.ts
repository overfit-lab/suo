import {
  approvalTypeIds,
  branchIds,
  conversationListIds,
  eventIds,
  operationIds,
  phaseIds,
  stopTargetIds,
  type ApprovalType,
  type ConversationList,
  type EventKind,
  type Operation,
  type Parent,
  type Phase,
  type StopTarget,
} from "../contracts/behavior.ts";
import {
  comparisonIds,
  isProviderId,
  providerIds,
  type Comparison,
  type Provider,
} from "../contracts/tree.ts";
import {
  isLearningNodeId,
  learningNodeIds,
  thresholdFields,
  thresholdIds,
  type LearningNode,
  type Threshold,
} from "../contracts/learning.ts";
import { nodeTypeIds, type NodeType } from "../contracts/nodes.ts";
import { seedNodeIds } from "./seed.ts";

export const modelBranchNames = {
  root: "Root",
  safety: "Safety and approvals",
  context_assembly: "Context assembly",
  dispatch: "Event dispatch",
  self_maintenance: "Self maintenance",
} satisfies Record<Parent, string>;

export const modelPhaseNames = {
  event: "Event trigger",
  context: "Prepare conversation",
  before_action: "Before operation",
  after_action: "After operation",
} satisfies Record<Phase, string>;

export const modelEventNames = {
  "clock.tick": "Clock tick",
  "message.received": "Message received",
  "schedule.due": "Schedule due",
  "project.changed": "Project changed",
  "project.check_failed": "Project check failed",
  "agent.requested": "Automation requested",
  "conversation.replied": "Child conversation replied",
  "task.dispatched": "Background task dispatched",
  "task.completed": "Background task completed",
  "task.waiting_input": "Task waiting for input",
  "task.failed": "Background task failed",
  "task.budget_exhausted": "Background task turn limit reached",
  "task.cost_exhausted": "Background task cost limit reached",
  "task.wall_time_exhausted": "Background task time limit reached",
  "task.needs_review": "Task needs review",
  "task.cancelled": "Background task cancelled",
  "action.completed": "Action completed",
  "action.needs_review": "Action needs review",
  "action.cancelled": "Action cancelled",
  "action.failed": "Action failed",
  "action.denied": "Action denied",
  "intention.due": "Follow-up due",
  "memory.confirmed": "Memory confirmed",
  "approval.created": "Approval requested",
  "approval.expired": "Approval expired",
  "skill.failed": "Skill failed",
  "skill.escalated": "Skill needs assistance",
  "feed.new_item": "New feed item",
  "email.message": "New email message",
  message: "Context message request",
} satisfies Record<EventKind, string>;

export const modelOperationNames = {
  task_list: "List tasks",
  task_get: "Get task",
  commitment_list: "List commitments",
  commitment_get: "Get commitment",
  schedule_list: "List schedules",
  schedule_get: "Get schedule",
  rule_list: "List rules",
  rule_get: "Get rule",
  skill_list: "List skills",
  skill_get: "Get skill",
  conversation_list: "List conversations",
  conversation_get: "Get conversation",
  project_list: "List projects",
  project_get: "Get project",
  agent_list: "List assistants",
  intention_list: "List follow-ups",
  history_search: "Search conversation history",
  message_get: "Read message",
  react: "React with emoji",
  memory_search: "Search memories",
  memory_get: "Read memory",
  memory_propose: "Propose memory",
  time_get: "Get time",
  status_get: "Get status",
  artifact_get: "Read attachment",
  artifact_create: "Create file",
  schedule_create: "Create schedule",
  schedule_cancel: "Delete schedule",
  schedule_outcome: "Record schedule outcome",
  delegate: "Delegate task",
  review: "Review code",
  wait_agents: "Wait for subagents",
  send_agent: "Message subagent",
  cancel_agent: "Cancel subagent",
  note_parent: "Report progress",
  schedule_update: "Update schedule",
  task_update: "Update task",
  task_cancel: "Cancel task",
  task_start: "Start task",
  task_send: "Message task",
  intention_create: "Create follow-up",
  intention_cancel: "Cancel follow-up",
  spawn_session: "Start child session",
  wait_sessions: "Wait for child sessions",
  send_session: "Message child session",
  read_session: "Read child session",
  list_sessions: "List child sessions",
  cancel_session: "Cancel child session",
  open_conversation: "Open conversation",
  conversation_note: "Leave conversation note",
  conversation_send: "Send conversation request",
  commitment_set: "Add commitment",
  commitment_close: "Complete commitment",
  tree_get: "View behavior tree",
  workspace_guide: "Read workspace guide",
  workspace_skill: "Read workspace skill",
  rule_simulate: "Simulate rule",
  skill_remove: "Delete skill",
  skill_learn: "Learn skill",
  progress_report: "Update progress",
  input_request: "Request input",
  result_submit: "Submit result",
  create_task: "Create task",
  agent_run: "Run assistant",
  skill_run: "Run skill",
  notify_owner: "Send reminder",
  message_send: "Send message",
  tree_evolve: "Update behavior tree",
  tree_edit: "Edit behavior tree node",
  tree_set_agent: "Set node assistant",
  tree_set_learning: "Set learning limits",
  tree_remove: "Delete behavior tree rule",
  read: "Read file",
  write: "Write file",
  edit: "Edit file",
  ls: "List directory",
  find: "Find files",
  grep: "Search file contents",
  codemode: "Run program",
  bash: "Run command",
  powershell: "Run command",
  process: "Manage process",
  tool_search: "Find available tools",
  web_fetch: "Read web page",
  web_search: "Search web",
  browser: "Use browser",
  feed_subscribe: "Subscribe to feed",
  feed_unsubscribe: "Unsubscribe from feed",
  feed_list: "List feeds",
  feed_read: "Read feed items",
  feed_read_article: "Read feed article",
  feed_poll: "Check feeds",
  email_list_folders: "List email folders",
  email_search: "Search email",
  email_read: "Read email",
  email_mark_read: "Mark email read",
  email_move_folder: "Move email",
  email_create_draft: "Create email draft",
  email_send: "Send email",
} satisfies Record<Operation, string>;

export const modelStopTargetNames = {
  run: "Current run",
  branch: "Current branch only",
} satisfies Record<StopTarget, string>;

export const modelConversationListNames = {
  task: "Task",
  commitment: "Commitment",
  schedule: "Schedule",
  rule: "Rule",
  skill: "Skill",
} satisfies Record<ConversationList, string>;

export const modelProviderNames = {
  memory: "Personal memory",
  skills: "Enabled skills",
  tasks: "Tasks and commitments",
  profile: "User background",
  schedule: "Upcoming schedule and follow-ups",
} satisfies Record<Provider, string>;

export const modelComparisonNames = {
  eq: "equals",
  ne: "does not equal",
  gt: "greater than",
  lt: "less than",
  gte: "at least",
  lte: "at most",
  contains: "contains",
  in: "is one of",
  exists: "exists",
} satisfies Record<Comparison, string>;

export const modelLearningNodeNames = {
  experience_curation: "Experience curation",
  memory_consolidation: "Memory consolidation",
  skill_extraction: "Skill extraction",
  tree_evolution: "Behavior tree evolution",
  distill: "Rule distillation",
} satisfies Record<LearningNode, string>;

export const modelThresholdNames = Object.fromEntries(
  Object.entries(thresholdFields).map(([id, field]) => [id, field.describe]),
) as Record<Threshold, string>;

export const modelApprovalTypeNames = {
  native: "Assistant permission request",
  mcp: "External tool call",
} satisfies Record<ApprovalType, string>;

const nodeTypeTitles = {
  selector: "Selector",
  sequence: "Sequence",
  parallel: "Parallel",
  timeout: "Timeout",
  inverter: "Invert result",
  retry: "Retry on failure",
  cooldown: "Cooldown",
  force_success: "Ignore failure",
  condition: "Condition",
  agent: "Run assistant",
  skill: "Run skill",
  remind: "Send reminder",
  message: "Send message",
  inject: "Inject context",
  ask: "Request approval",
  stop: "Stop execution",
  nothing: "No action",
} satisfies Record<NodeType, string>;

export const modelNodeTypeNames = Object.fromEntries(
  nodeTypeIds.map((type) => [type, nodeTypeTitles[type]]),
) as Record<NodeType, string>;

const builtinNodeTitles = {
  root: "Suo",
  safety: "Safety and approvals",
  native: "Assistant permission request",
  mcp: "External tool call",
  context_assembly: "Context assembly",
  personal_context: "Private personal context",
  wake_context: "Autonomous wake context",
  plan_context: "Plan mode guide",
  dispatch: "Event dispatch",
  agent_request: "Handle automation requests",
  schedule_task: "Run scheduled task",
  owner_message: "Hand off to main assistant",
  task_report: "Handle task reports",
  skill_request: "Handle skill failures",
  task_request: "Run background task",
  intention_request: "Proactive follow-up",
  learning_evolution: "Learning and evolution",
  ...modelLearningNodeNames,
  consolidation: "Consolidate and distill",
  default_notice: "Event delivery",
  event_reminder: "Send reminder",
  event_message: "Send message",
  self_maintenance: "Self maintenance",
} satisfies Record<string, string>;

export const modelBuiltinNodeNames = Object.fromEntries(
  [...seedNodeIds].map((id) => {
    const title = (builtinNodeTitles as Record<string, string>)[id];
    if (!title) throw new Error(`Missing built-in node title: ${id}`);
    return [id, title] as const;
  }),
) as Record<keyof typeof builtinNodeTitles, string>;

export type EntryIdentity = {
  id: string;
  type: string;
  mount?: string;
  builtin?: string;
  providers?: string[];
};

export function modelEntryTitle(entry: EntryIdentity): string {
  const builtin =
    modelBuiltinNodeNames[entry.id as keyof typeof modelBuiltinNodeNames];
  if (builtin) return builtin;
  if (entry.mount) {
    const branch = modelBranchNames[entry.mount as Parent];
    if (branch) return branch;
  }
  if (entry.type === "inject" && entry.providers?.length) {
    const provider = entry.providers[0];
    if (isProviderId(provider)) return modelProviderNames[provider];
  }
  if (entry.type === "skill" && entry.builtin) {
    if (isLearningNodeId(entry.builtin))
      return modelLearningNodeNames[entry.builtin];
  }
  const kind = modelNodeTypeNames[entry.type as keyof typeof modelNodeTypeNames];
  return kind ?? entry.id;
}

export const modelNames = {
  branches: modelBranchNames,
  phases: modelPhaseNames,
  events: modelEventNames,
  operations: modelOperationNames,
  stopTargets: modelStopTargetNames,
  lists: modelConversationListNames,
  providers: modelProviderNames,
  comparisons: modelComparisonNames,
  learningNodes: modelLearningNodeNames,
  thresholds: modelThresholdNames,
  approvalTypes: modelApprovalTypeNames,
} as const;

export const modelNameIds = {
  branches: branchIds,
  phases: phaseIds,
  events: eventIds,
  operations: operationIds,
  stopTargets: stopTargetIds,
  lists: conversationListIds,
  providers: providerIds,
  comparisons: comparisonIds,
  learningNodes: learningNodeIds,
  thresholds: thresholdIds,
  approvalTypes: approvalTypeIds,
} as const;
