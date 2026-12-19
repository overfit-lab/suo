import { validateSkills } from "../behavior/skillNodes.ts";
import { visibleProjects } from "../permissions/projects.ts";
import { conversationLists } from "../contracts/behavior.ts";
import { z } from "zod";
import { eventNames, learningCapabilities } from "../contracts/policies.ts";
import type { Life } from "../core/life.ts";
import { ensure, uid } from "../storage/index.ts";
import { sanitize } from "../context/index.ts";
import {
  messageForAgent,
  taskForAgent,
  topicForAgent,
} from "../context/agentView.ts";
import { ruleGuide, tick, validateTree } from "../behavior/index.ts";
import { skillSchema } from "../skills/index.ts";
import type { Item } from "../contracts/index.ts";
import { type Expose, text, id, obj } from "./index.ts";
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
      kind === "skill" ? "List shared skills across chats." : `List ${plural} in this chat.`,
      {},
      () =>
        (kind === "rule"
          ? work.tree.visibleRules(chat).slice(0, 40)
          : s.all(kind, kind === "skill" ? undefined : chat, 40)
        ).map((row) => (view ? view(row) : sanitize(row))),
      { read: true },
    );
    expose(
      kind + "_get",
      `Get one ${singular} by ID.`,
      { id },
      (a) => {
        const row = own(a.id, kind);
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
      includeArchive: z
        .boolean()
        .default(false)
        .describe("Include archived"),
    },
    (a) => work.memory.get(chat, a.id, a.includeArchive),
    { read: true },
  );
  expose("notify_owner", "Leave a message for the user.", { title: text, body: text }, (a) =>
    s.inbox(chat, a.title, a.body),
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
    const linked = s.need(chat).projectId;
    return visibleProjects(s, chat).map(
      ({ id, title, directory, projectChat, binding }) => ({
        id,
        title,
        directory,
        projectChat: binding ? projectChat : undefined,
        linked: linked === id,
        current: !!binding && projectChat === chat,
      }),
    );
  };
  expose("project_list", "List linked projects and their project chats.", {}, projects, {
    read: true,
  });
  expose(
    "project_get",
    "Get a project and its project chat by ID.",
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
  expose("topic_link", "Link a message to a topic.", { messageId: id, topicId: id }, (a) =>
    chats.link(chat, a.messageId, a.topicId),
  );
  expose(
    "schedule_create",
    "Create a reminder at an ISO time.",
    {
      title: text,
      when: text.describe("ISO time"),
      repeat: z
        .enum(["once", "daily", "weekly", "weekdays"])
        .optional()
        .describe("Repeat rule; defaults to once"),
    },
    (a) => work.schedule(chat, a.title, a.when, a.repeat),
  );
  expose(
    "schedule_update",
    "Reschedule a reminder; keeps its repeat rule and timezone.",
    { id, when: text.describe("New time"), title: text.describe("New title") },
    (a) =>
      s.tx(() => {
        const old = own(a.id, "schedule");
        s.patch(old.id, { status: "cancelled" });
        return work.schedule(chat, a.title, a.when, old.repeat, old.zone);
      }),
  );
  expose("schedule_cancel", "Cancel a reminder.", { id }, (a) =>
    s.patch(own(a.id, "schedule").id, { status: "cancelled" }),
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
      throughSeq: z.number().optional().describe("Fork at sequence"),
      prompt: text.optional().describe("Initial prompt"),
    },
    (a) => {
      ensure(related().length <= 8, "已达委派数量上限");
      const c = chats.new(
        {
          title: a.title,
          relation: a.relation,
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
    expose(
      name,
      description,
      { id, text },
      (a) => {
        ensure(a.id !== chat && related().some((c) => c.id === a.id), "无权转发");
        return name === "chat_note"
          ? messageForAgent(s.add(a.id, "system", a.text, { from: chat }))
          : chats.send(
              a.id,
              { text: a.text, clientMessageId: uid() },
              "delegate",
            );
      },
    );
  expose(
    "task_update",
    "Change a task's title.",
    { id, title: text },
    (a) => taskView(s.patch(own(a.id, "task").id, { title: a.title })),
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
    (a) => taskView(own(a.id, "task")),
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
  expose(
    "tree_get",
    "View suo's behavior tree, built-in events and rules visible to this chat.",
    {},
    () => ({
      ...work.tree.forAgent(chat),
      events: eventNames,
      guide: ruleGuide,
    }),
    { read: true },
  );
  expose(
    "rule_simulate",
    "Simulate the behavior tree with a sample root and event; no side effects.",
    { root: obj, event: obj },
    (a) => {
      validateTree(a.root, "simulation");
      validateSkills(s, a.root);
      return tick(a.root, { event: a.event });
    },
    { read: true },
  );
  const learning = learningCapabilities(s.prefs()["learning.mode"]);
  if (learning.author) {
    if (chat === "main" && learning.execute)
      expose(
        "tree_set_agent",
        "Set the built-in assistant node shared by all chats.",
        {
          id: id.describe("Node ID from tree_get"),
          revision: z.number().int().nonnegative().describe("Root revision"),
          agent: z.string().min(1).nullable().describe("Assistant ID; null inherits"),
        },
        (args) => {
          const current = learningCapabilities(s.prefs()["learning.mode"]);
          ensure(current.author && current.execute, "请开启自动学习");
          return work.tree.setAgent(args.id, args.agent, args.revision);
        },
        {
          effect: "send",
          approval: (args) =>
            `更改所有聊天的助手设置，${args.agent ? `将相关内容交给 ${args.agent}` : "恢复跟随聊天或任务"}`,
        },
      );
    expose(
      "tree_evolve",
      "Create or replace a behavior tree rule; definition structure is in the guide from tree_get. Updating needs id, revision and the full definition.",
      {
        title: text,
        definition: obj.describe("See guide from tree_get"),
        id: id.optional().describe("Rule ID"),
        revision: z.number().optional().describe("Rule revision"),
      },
      (a) =>
        work.tree.save(chat, a.title, a.definition, a.id, a.revision, false),
      {
        approval: (args) => {
          const agents = validateTree(args.definition.root, "simulation");
          validateSkills(s, args.definition.root);
          if (agents.size)
            return `允许规则「${args.title}」将相关内容交给 ${[...agents].join("、")}？`;
        },
      },
    );
    expose(
      "tree_remove",
      "Delete one rule in this chat and its child nodes.",
      {
        id: id.describe("Rule ID"),
        revision: z.number().int().positive().describe("Current revision"),
      },
      (a) => work.tree.remove(chat, a.id, a.revision, false),
      {
        effect: "delete",
        approval: (a) => {
          const rule = work.tree.deletionTarget(chat, a.id, a.revision, false);
          return `删除规则「${rule.title}」及其全部子节点`;
        },
      },
    );
    expose(
      "skill_remove",
      "Delete all versions of one shared skill across all chats. Use the latest version's id and revision from skill_list.",
      { id, revision: z.number().int().positive() },
      (a) => {
        ensure(learningCapabilities(s.prefs()["learning.mode"]).author, "学习已暂停");
        return work.skills.remove(a.id, a.revision);
      },
      {
        effect: "delete",
        approval: (a) => {
          const { skill, ids } = work.skills.deletionTarget(a.id, a.revision);
          return `删除技能「${skill.title}」的全部 ${ids.size} 个版本`;
        },
      },
    );
    expose(
      "skill_learn",
      'Submit an instruction or JavaScript program skill. Program skills need program and test: program exports main(input) returning {status: "ok"|"escalate"|"needs_input"|"failed"}; test exports main() returning true or {ok:true}; optional check exports main({input, result}) returning true; program may also export named helper functions. Test and check may use named imports only from ./program.mjs, e.g. import { main as run, classify } from "./program.mjs". Each file must export main. No default exports, dynamic imports, top-level await, Node.js, fetch or external modules. Invalid modules return file, line and column before a version is saved. Each program version requires user review before execution, including tests. Skills are shared across chats. Use the Code Mode tool interface await tools.<name>(args) in the calling chat. examples: {input, expected}.',
      { ...skillSchema.shape, priorId: id.optional() },
      (a) => work.skills.learn(chat, a, a.priorId, runId),
    );
  }
  if (!learning.execute) return;
  expose("skill_test", "Run a skill's test.", { id }, (a, active) =>
    work.skills.test(chat, a.id, active),
  );
  expose(
    "skill_run",
    "Run a program skill or trial a version pending verification.",
    { id, input: obj },
    (a, active) =>
      work.skills.execute(chat, a.id, a.input, active, {
        trial: true,
      }),
  );
  expose(
    "skill_check",
    "Verify independently with this version's checker.",
    { id, input: obj, result: obj },
    (a, active) =>
      work.skills.run(
        chat, a.id,
        "check",
        { input: a.input, result: a.result },
        active,
      ),
  );
}
