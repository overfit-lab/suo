import type { Effect } from "./effects.ts";

export type OperationRequirement =
  | "workspace"
  | "identity"
  | "tasks"
  | "conversations"
  | "subagents";

export type OperationReceipt =
  | "count"
  | "items"
  | "content"
  | "process"
  | "bytes"
  | "id";

export interface OperationSpec {
  readonly effect: Effect;
  readonly readOnly: boolean;
  readonly dynamicEffect?: boolean;
  readonly shell?: boolean;
  readonly primary?: boolean;
  readonly requires?: readonly OperationRequirement[];
  readonly receipt?: OperationReceipt;
  /** Ask the owner for confirmation in modes other than full access. */
  readonly confirm?: boolean;
}

const spec = (
  effect: Effect,
  readOnly: boolean,
  extra: Partial<OperationSpec> = {},
): OperationSpec => ({ effect, readOnly, ...extra });
const read = (extra: Partial<OperationSpec> = {}) =>
  spec("read", true, extra);
const change = (extra: Partial<OperationSpec> = {}) =>
  spec("change", false, extra);

const taskChange = change({ requires: ["tasks"] });
const identityChange = change({ requires: ["identity"] });
const conversationChange = change({ requires: ["conversations"] });
const subagentChange = change({ requires: ["subagents"] });
const shellCommand = change({
  primary: true,
  requires: ["workspace"],
  shell: true,
  dynamicEffect: true,
  receipt: "process",
});

const entries = {
  // Task board and follow-up
  task_list: read({ primary: true, receipt: "count" }),
  task_get: read({ primary: true }),
  task_update: taskChange,
  task_start: taskChange,
  task_send: taskChange,
  task_cancel: taskChange,
  create_task: change({ primary: true, requires: ["tasks"], receipt: "id" }),
  commitment_list: read({ receipt: "count" }),
  commitment_get: read(),
  commitment_set: identityChange,
  commitment_close: identityChange,
  intention_list: read({ primary: true, receipt: "count" }),
  intention_create: change({
    primary: true,
    requires: ["identity"],
    receipt: "id",
  }),
  intention_cancel: change({ primary: true, requires: ["identity"] }),
  progress_report: read({ primary: true }),
  input_request: read({ primary: true }),
  result_submit: read({ primary: true }),

  // Schedule
  schedule_list: read({ receipt: "count" }),
  schedule_get: read(),
  schedule_create: change({
    requires: ["identity"],
    receipt: "id",
  }),
  schedule_update: identityChange,
  schedule_cancel: identityChange,
  schedule_outcome: identityChange,

  // Unified child sessions
  spawn_session: change({
    primary: true,
    requires: ["conversations"],
    receipt: "id",
  }),
  wait_sessions: read({ primary: true }),
  send_session: conversationChange,
  read_session: read({ primary: true }),
  list_sessions: read({ primary: true, receipt: "count" }),
  cancel_session: conversationChange,

  // Conversations, projects and agents
  conversation_list: read({ receipt: "count" }),
  conversation_get: read(),
  project_list: read({ primary: true, receipt: "count" }),
  project_get: read(),
  agent_list: read({ receipt: "count" }),
  open_conversation: change({
    primary: true,
    requires: ["conversations"],
    receipt: "id",
  }),
  conversation_note: conversationChange,
  conversation_send: conversationChange,
  history_search: read({ primary: true, receipt: "count" }),
  message_get: read({ receipt: "content" }),
  react: read({ primary: true }),
  notify_owner: change({ primary: true }),
  message_send: change(),

  // Memory and behavior tree
  memory_search: read({ primary: true, receipt: "count" }),
  memory_get: read(),
  memory_propose: change({
    primary: true,
    requires: ["identity"],
    receipt: "id",
  }),
  tree_get: read({ primary: true }),
  tree_edit: change({
    requires: ["identity"],
    confirm: true,
  }),
  tree_set_agent: change({
    requires: ["identity"],
    confirm: true,
  }),
  tree_set_learning: change({
    requires: ["identity"],
    confirm: true,
  }),
  tree_evolve: change({
    dynamicEffect: true,
    requires: ["identity"],
    receipt: "id",
  }),
  tree_remove: spec("delete", false, { requires: ["identity"] }),
  rule_simulate: read(),
  rule_list: read({ receipt: "count" }),
  rule_get: read(),
  skill_list: read({ receipt: "count" }),
  skill_get: read(),
  skill_run: change({ primary: true }),
  skill_learn: identityChange,
  skill_remove: spec("delete", false, { requires: ["identity"] }),

  // Delegation and subagents
  delegate: change({
    primary: true,
    requires: ["subagents"],
  }),
  review: change({
    primary: true,
    requires: ["subagents"],
  }),
  wait_agents: read({ primary: true }),
  send_agent: change({
    primary: true,
    requires: ["subagents"],
  }),
  cancel_agent: change({
    primary: true,
    requires: ["subagents"],
  }),
  note_parent: change({ primary: true }),

  // Time, status and artifacts
  time_get: read({ primary: true }),
  status_get: read({ primary: true }),
  artifact_get: read({ primary: true, receipt: "content" }),
  artifact_create: change({ primary: true, receipt: "id" }),

  // Workspace files and shell
  read: read({
    primary: true,
    requires: ["workspace"],
    receipt: "content",
  }),
  write: change({
    primary: true,
    requires: ["workspace"],
    receipt: "bytes",
  }),
  edit: change({
    primary: true,
    requires: ["workspace"],
    receipt: "bytes",
  }),
  ls: read({
    primary: true,
    requires: ["workspace"],
    receipt: "items",
  }),
  find: read({
    primary: true,
    requires: ["workspace"],
    receipt: "items",
  }),
  grep: read({
    primary: true,
    requires: ["workspace"],
    receipt: "items",
  }),
  workspace_guide: read({ primary: true, requires: ["workspace"] }),
  workspace_skill: read({ primary: true, requires: ["workspace"] }),
  bash: shellCommand,
  powershell: shellCommand,
  process: spec("read", true, {
    primary: true,
    requires: ["workspace"],
    dynamicEffect: true,
    receipt: "process",
  }),
  codemode: change(),

  // Web and browser
  tool_search: read({ primary: true, receipt: "count" }),
  web_search: read({ primary: true }),
  web_fetch: read({ primary: true, receipt: "content" }),
  browser: spec("read", true, {
    primary: true,
    dynamicEffect: true,
  }),

  // Feeds
  feed_subscribe: change({ primary: true }),
  feed_unsubscribe: change(),
  feed_list: read({ primary: true }),
  feed_read: read({ primary: true }),
  feed_read_article: read({ primary: true }),
  feed_poll: change(),

  // Email
  email_list_folders: read(),
  email_search: read({ primary: true }),
  email_read: read({ primary: true }),
  email_mark_read: change(),
  email_move_folder: change(),
  email_create_draft: change({ primary: true }),
  email_send: spec("send", false, {
    primary: true,
    requires: ["conversations"],
  }),

  // Behavior tree helper operations recorded for permissions and traces
  agent_run: read(),
} as const satisfies Record<string, OperationSpec>;

export const operationSpecs: Readonly<Record<string, OperationSpec>> =
  Object.freeze(entries);

export type Operation = keyof typeof entries;
export const operationIds = Object.keys(entries) as Operation[];

export function operationSpec(name: string): OperationSpec | undefined {
  return operationSpecs[name];
}

export function operationEffect(
  name: string,
  fallback: Effect = "change",
): Effect {
  return operationSpecs[name]?.effect ?? fallback;
}

export function operationRequires(
  name: string,
  requirement: OperationRequirement,
): boolean {
  return !!operationSpecs[name]?.requires?.includes(requirement);
}

export const primaryOperations = Object.entries(entries)
  .filter(([, item]) => item.primary)
  .map(([name]) => name);

export function isPrimaryOperation(name: string): boolean {
  return !!operationSpecs[name]?.primary;
}

export const workspaceOperations = Object.entries(entries)
  .filter(([, item]) => item.requires?.includes("workspace"))
  .map(([name]) => name);

export const identityOperations = Object.entries(entries)
  .filter(([, item]) => item.requires?.includes("identity"))
  .map(([name]) => name);

export const taskOperations = Object.entries(entries)
  .filter(([, item]) => item.requires?.includes("tasks"))
  .map(([name]) => name);

export const conversationOperations = Object.entries(entries)
  .filter(([, item]) => item.requires?.includes("conversations"))
  .map(([name]) => name);

export const subagentOperations = Object.entries(entries)
  .filter(([, item]) => item.requires?.includes("subagents"))
  .map(([name]) => name);
