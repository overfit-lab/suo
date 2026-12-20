import { learningTools } from "./learning.ts";
import { executionChat } from "../context/projectScope.ts";
import { saveEntry, removeEntry, recordOutcome } from "../scheduler/entries.ts";
import { repeats } from "../contracts/calendar.ts";
import { visibleProjects } from "../permissions/projects.ts";
import { conversationLists } from "../contracts/behavior.ts";
import { z } from "zod";
import type { Life } from "../core/life.ts";
import { ensure, uid } from "../storage/index.ts";
import { sanitize } from "../context/index.ts";
import {
  messageForAgent,
  taskForAgent,
  topicForAgent,
} from "../context/agentView.ts";
import type { Item } from "../contracts/index.ts";
import { type Expose, text, id } from "./index.ts";
import { intend, intentionInput, cancelIntention } from "../autonomy/index.ts";
import { memoryInput, queryInput } from "../memory/index.ts";
export function conversationTools(
  work: Life,
  chat: string,
  runId: string,
  expose: Expose,
  own: (id: string, kind: string) => Item,
  limited: boolean,
) {
  const { s, chats } = work;
  expose(
    "history_search",
    "Search original messages in this chat.",
    { query: text },
    (a) => s.search(a.query, chat, 10, "assistant").map(messageForAgent),
    { read: true },
  );
  expose(
    "message_get",
    "Read an original message.",
    { id },
    (a) => {
      const msg = s.msg(a.id);
      ensure(msg.chat === chat && !msg.meta.suppressed, "无权读取");
      return { ...messageForAgent(msg), reference: chats.reference(msg) };
    },
    { read: true },
  );
  const taskView = (row: Item) => taskForAgent(row, s.prefs().timezone);
  const board = !limited && !s.need(chat).shared;
  const taskRead = (id: string) =>
    board ? s.need(id, "task") : own(id, "task");
  const listTitles: Record<string, [string, string]> = {
    task: ["tasks", "task"],
    topic: ["topics", "topic"],
    commitment: ["commitments", "commitment"],
    schedule: ["schedules", "schedule"],
    rule: ["rules", "rule"],
    skill: ["skills", "skill"],
  };
  for (const [kind] of Object.entries(conversationLists)) {
    const view =
      kind === "task" ? taskView : kind === "topic" ? topicForAgent : undefined;
    const [plural, singular] = listTitles[kind] ?? [kind + "s", kind];
    expose(
      kind + "_list",
      kind === "task"
        ? "List the shared task board."
        : kind === "skill"
          ? "List shared skills across chats."
          : `List ${plural} in this chat.`,
      {},
      () =>
        (kind === "rule"
          ? work.tree.visibleRules(chat).slice(0, 40)
          : s.all(
              kind,
              kind === "skill" || (kind === "task" && board) ? undefined : chat,
              40,
            )
        ).map((row) => (view ? view(row) : sanitize(row))),
      { read: true },
    );
    expose(
      kind + "_get",
      `Get one ${singular} by ID.`,
      { id },
      (a) => {
        const row = kind === "task" ? taskRead(a.id) : own(a.id, kind);
        if (kind === "schedule")
          return {
            ...row,
            occurrences: s
              .all("occurrence", chat)
              .filter((o) => o.scheduleId === row.id)
              .sort((a, b) => b.at - a.at)
              .slice(0, 50)
              .map(({ at, outcome, status }) => ({ at, outcome, status })),
          };
        return view ? view(row) : row;
      },
      {
        read: true,
      },
    );
  }
  expose(
    "memory_search",
    "Search memories by keyword.",
    queryInput,
    (a) => work.memory.recall(chat, a),
    { read: true },
  );
  expose(
    "memory_get",
    "Read a memory by address, key or ID.",
    {
      id: text,
      includeArchive: z.boolean().default(false).describe("Include archived"),
    },
    (a) => work.memory.get(chat, a.id, a.includeArchive),
    { read: true },
  );
  expose(
    "notify_owner",
    "Leave a message for the user.",
    { title: text, body: text },
    (a) => s.inbox(chat, a.title, a.body),
  );
  if (limited) return;
  expose(
    "memory_propose",
    "Submit a memory for user confirmation; it takes effect once confirmed.",
    memoryInput,
    (a) => work.memory.add(chat, a, runId),
  );
  expose(
    "commitment_set",
    "Record an open commitment.",
    { title: text, next: text.optional().describe("Next step") },
    (a) => s.put("commitment", { chat, ...a, status: "active" }),
  );
  expose(
    "intention_create",
    "Schedule a follow-up intention by future ms timestamp or event name.",
    intentionInput,
    (a) => intend(s, chat, a),
  );
  expose(
    "intention_list",
    "List follow-up intentions.",
    {},
    () => s.all("intention", chat, 40),
    { read: true },
  );
  expose("intention_cancel", "Stop a follow-up intention.", { id }, (a) =>
    cancelIntention(s, chat, a.id),
  );
  expose(
    "commitment_close",
    "Complete a commitment.",
    { id, proof: text.describe("Evidence that the commitment is done") },
    (a) =>
      s.patch(own(a.id, "commitment").id, {
        proof: a.proof,
        status: "completed",
      }),
  );
  const projects = () => {
    const linked = executionChat(s, chat).projectId;
    return visibleProjects(s, chat).map(
      ({ id, title, directory, projectKind, proactive, binding }) => ({
        id,
        title,
        directory,
        projectKind,
        proactive,
        linked: linked === id,
        current: !!binding && linked === id,
      }),
    );
  };
  expose("project_list", "List available projects.", {}, projects, {
    read: true,
  });
  expose(
    "project_get",
    "Get a project by ID.",
    { id },
    (a) => {
      const project = projects().find((p) => p.id === a.id);
      ensure(project, "请选择当前可用的项目", 403);
      return project;
    },
    { read: true },
  );
  expose("topic_create", "Create a topic.", { title: text }, (a) =>
    topicForAgent(chats.topic(chat, a.title)),
  );
  expose(
    "topic_update",
    "Save a checkpoint and optional decision on a topic.",
    {
      id,
      checkpoint: text.describe("Checkpoint/progress"),
      decision: text.optional().describe("Decision"),
      expectedRevision: z.number().describe("Topic revision"),
    },
    (a) => {
      const old = own(a.id, "topic");
      const updated = s.patch(
        a.id,
        {
          checkpoint: a.checkpoint,
          source: s.get(runId)?.messageId,
          decisions: [
            ...(old.decisions || []),
            ...(a.decision
              ? [{ text: a.decision, runId, source: s.get(runId)?.messageId }]
              : []),
          ],
        },
        a.expectedRevision,
      );
      return topicForAgent(updated);
    },
  );
  expose(
    "topic_link",
    "Link a message to a topic.",
    { messageId: id, topicId: id },
    (a) => chats.link(chat, a.messageId, a.topicId),
  );
  const entryFields = {
    until: text.nullable().optional(),
    note: z.string().optional(),
    zone: text.optional(),
    repeat: z.enum(repeats).optional(),
  };
  expose(
    "schedule_create",
    "Create a reminder with ISO start and optional end.",
    { title: text, when: text, ...entryFields },
    (a) => saveEntry(s, chat, { ...a, at: a.when }, "agent"),
  );
  expose(
    "schedule_update",
    "Edit your own reminder.",
    { id, when: text.optional(), title: text.optional(), ...entryFields },
    (a) =>
      saveEntry(s, chat, { ...a, at: a.when }, "agent", own(a.id, "schedule")),
  );
  expose(
    "schedule_cancel",
    "Move your reminder to recently deleted.",
    { id },
    (a) => removeEntry(s, own(a.id, "schedule"), chat, "agent"),
  );
  expose(
    "schedule_outcome",
    "Record a result for a specific occurrence of your own reminder.",
    {
      id,
      at: z.number().describe("Occurrence start in milliseconds"),
      outcome: text,
    },
    (a) =>
      recordOutcome(s, own(a.id, "schedule"), chat, "agent", a.at, a.outcome),
  );
  const related = () =>
    s.all("chat").filter((c) => c.id === chat || c.origin === chat);
  expose(
    "chat_list",
    "List chats you created or manage.",
    {},
    () => related().map((c) => ({ id: c.id, title: c.title })),
    { read: true },
  );
  expose(
    "chat_get",
    "Get chat details.",
    { id },
    (a) => {
      const c = related().find((c) => c.id === a.id);
      ensure(c, "没有访问权限");
      const { id, title, type, parentId, archived, projectId } = c;
      return { id, title, type, parentId, archived, projectId };
    },
    { read: true },
  );
  expose(
    "chat_open",
    "Create a chat; optionally fork a branch at a sequence number.",
    {
      title: text,
      relation: z.enum(["new", "sub"]).describe("new or sub"),
      work_in: id.optional(),
      workspace: z.enum(["new", "share"]).optional(),
      throughSeq: z.number().optional().describe("Fork at sequence"),
      prompt: text.optional().describe("Initial prompt"),
    },
    (a) => {
      ensure(related().length <= 8, "已达委派数量上限");
      if (a.work_in)
        ensure(
          projects().some((p) => p.id === a.work_in),
          "请选择可用项目",
          403,
        );
      const c = chats.new(
        {
          title: a.title,
          relation: a.relation,
          work_in: a.work_in ?? executionChat(s, chat).projectId,
          workspace: a.workspace,
          parentId: a.relation === "sub" ? chat : undefined,
          ...(a.throughSeq
            ? {
                sourceConversationId: chat,
                throughSeq: a.throughSeq,
                mode: "fork",
              }
            : {}),
          prompt: a.prompt,
          backend: s.need(chat).backend,
        },
        "agent",
      );
      s.patch(c.id, { origin: chat });
      return { conversationId: c.id };
    },
  );
  for (const [name, description] of [
    ["chat_note", "Leave a system note in a chat you created."],
    ["chat_send", "Send a delegated request to a chat you created."],
  ] as const)
    expose(name, description, { id, text }, (a) => {
      ensure(a.id !== chat && related().some((c) => c.id === a.id), "无权转发");
      return name === "chat_note"
        ? messageForAgent(s.add(a.id, "system", a.text, { from: chat }))
        : chats.send(
            a.id,
            { text: a.text, clientMessageId: uid() },
            "delegate",
          );
    });
  expose("task_update", "Change a task's title.", { id, title: text }, (a) =>
    taskView(s.patch(own(a.id, "task").id, { title: a.title })),
  );
  expose("task_cancel", "Cancel a task.", { id }, (a) =>
    taskView(work.controlTask(own(a.id, "task").id, "cancel")),
  );
  expose(
    "agent_list",
    "List assistant IDs for agent nodes; background=true limits to background-capable assistants.",
    { background: z.boolean().optional().describe("Background-capable only") },
    (args) => work.runtime.agents(args.background),
    { read: true },
  );
  expose(
    "agent_spawn",
    "Start a task that has not started yet.",
    { id, relation: z.enum(["new", "sub", "worker"]) },
    (a) => taskView(work.controlTask(own(a.id, "task").id, "start", a)),
  );
  expose(
    "agent_status",
    "Check task progress.",
    { id },
    (a) => taskView(taskRead(a.id)),
    {
      read: true,
    },
  );
  expose(
    "agent_send",
    "Add a requirement to a queued or running task, or answer a task's question.",
    { id, note: text.describe("Requirement or answer") },
    (a) => taskView(work.controlTask(own(a.id, "task").id, "send", a)),
  );
  learningTools(work, chat, runId, expose);
}
