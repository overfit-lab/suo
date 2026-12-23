import { providerIds } from "../contracts/tree.ts";
import { defaultParent } from "../contracts/behavior.ts";
import {
  phaseActions,
  triggerPhaseIds,
  type TriggerPhase,
} from "../contracts/nodes.ts";
import { conditionOperators } from "./evaluator.ts";
import {
  modelApprovalTypeNames,
  modelBranchNames,
  modelComparisonNames,
  modelEventNames,
  modelLearningNodeNames,
  modelOperationNames,
  modelPhaseNames,
  modelProviderNames,
  modelStopTargetNames,
} from "./modelNames.ts";

export const ruleGuide = {
  definition: {
    parent:
      "Parent branch ID; see parents. Defaults to defaultParent when omitted.",
    phase: "Run phase ID; see phases.",
    on: "Trigger ID: an events key in the event phase (use schedule_create with scheduleKind='task' for conversation-scoped timed execution), message in context, an operations key in before_action or after_action, or native/mcp for approval.",
    order: "Number; lower values run first.",
    dedupeBy: ["Fact paths used for deduplication."],
    root: "Node tree. All rules are Life-level; use when conditions (such as conversation.id, conversation.projectId or event.projectId) to narrow matching.",
  },
  phases: Object.fromEntries(
    triggerPhaseIds.map((phase) => [phase, [...phaseActions(phase)]]),
  ) as Record<TriggerPhase, string[]>,
  phaseNames: modelPhaseNames,
  providers: providerIds,
  providerNames: modelProviderNames,
  comparisons: modelComparisonNames,
  parents: modelBranchNames,
  stopTargets: modelStopTargetNames,
  events: modelEventNames,
  operations: modelOperationNames,
  approvalTypes: modelApprovalTypeNames,
  learningNodes: modelLearningNodeNames,
  defaultParent,
  nodes: {
    when:
      "Every node accepts a condition {path,op,value} or {path,op,ref}; combine conditions with {all:[...]}, {any:[...]} or {not:...}. ref points to another fact path. Time facts include now, hour, minute, weekday and quiet.",
    groups: {
      selector: "Try children in order; the first success wins.",
      sequence: "Run children in order; all must succeed.",
      parallel:
        "policy all (default) requires all children to succeed; any succeeds when one child succeeds and stops the remaining children once the result is decided; collect waits for all children and collects failures.",
      timeout: "Stop the single child after seconds and return failure.",
      retry: "Retry the single child up to count times on failure.",
      cooldown:
        "Run the single child; while cooling down it fails immediately without running, and a successful child starts a cooldown lasting seconds.",
      inverter: "Invert the single child's result.",
      force_success:
        "Treat both success and failure from the single child as success.",
    },
    condition: {
      path: "Fact path, for example event.text.",
      op: conditionOperators,
      value: "Value to compare; in uses an array.",
    },
    leaf: {
      remind:
        "Send to the inbox. template is the body and titleTemplate defaults to the rule title; both support {{path}} placeholders.",
      message:
        "Send to the current conversation. template supports {{path}} placeholders. The message stays available to the assistant afterwards.",
      agent:
        "Hand off to an assistant. reason sets the work request and agent selects an assistant ID from agent_list; omit agent to follow the conversation or task. Assistant and skill nodes can set output for later nodes to read from results.<name>.",
      skill:
        "Run the currently enabled program skill by skillId.",
      nothing: "End and treat the work as handled.",
      stop:
        "In before_action, block the operation. In other phases, stop the current execution and cancel the turn or task that initiated the operation; set target to a stopTargets key (branch stops only the current top-level rule).",
      inject:
        "Inject context from template, memory (array of memory addresses) or providers (array of source names).",
      ask: "Request user approval.",
    },
  },
};
