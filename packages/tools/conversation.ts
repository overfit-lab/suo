import { mainConversationId } from "../contracts/conversation.ts";
import { saveEntry, removeEntry, recordOutcome } from "../scheduler/entries.ts";
import { repeats, scheduleKinds } from "../contracts/calendar.ts";
import { forkSelection } from "../contracts/conversation.ts";
import { taskTarget } from "../contracts/tasks.ts";
import { dispatchTask } from "../tasks/triggers.ts";
import { conversationListIds } from "../contracts/behavior.ts";
import { z } from "zod";
import type { ToolHost } from "./types.ts";
import type { RunContext } from "../contracts/run.ts";
import { ensure, uid } from "../storage/index.ts";
import { sanitize } from "../conversations/index.ts";
import {
  memoryForAgent,
  messageForAgent,
  skillForAgent,
  skillSummaryForAgent,
} from "../context/agentView.ts";
import type { Item } from "../contracts/index.ts";
import { type Expose, text, id } from "./index.ts";
import { intend, intentionInput, cancelIntention } from "../autonomy/index.ts";
import {
  includeArchive,
  memoryInput,
  queryInput,
} from "../contracts/memory.ts";
import { taskView } from "../tasks/index.ts";
import { learningCapabilities } from "../contracts/policies.ts";

export function conversationTools(
  work: ToolHost,
  run: RunContext,
  expose: Expose,
  own: (id: string, kind: string) => Item,
) {
  const { s, conversations } = work;
  const conversationId = run.conversationId ?? mainConversationId;
  const conversation = s.need(conversationId, "conversation");
  const writable = run.capability.writeIdentity && run.authority !== "other";

  expose(
    "history_search",
    "Search original messages in this conversation.",
    { query: text },
    (a) =>
      s.search(a.query, conversationId, 10, "assistant").map(messageForAgent),
  );
  expose("message_get", "Read an original message.", { id }, (a) => {
    const message = s.msg(a.id);
    ensure(
      message.conversationId === conversationId && !message.meta.suppressed,
      "Not allowed to read this message",
    );
    return {
      ...messageForAgent(message),
      reference: conversations.reference(message),
    };
  });
  if (run.role === "primary" && run.messageId) {
    expose(
      "react",
      "Add a single emoji reaction to the user's message when a quick reaction fits naturally (for example 👀 while checking something, or 👍 / 😄 in casual chat).",
      {
        emoji: z
          .string()
          .trim()
          .min(1)
          .max(16)
          .describe("Single emoji reaction, e.g. 👀, 👍, 😄, 🤔, ❤️"),
      },
      (a) => {
        const target = s.findMessage(run.messageId!);
        ensure(
          target && target.conversationId === conversationId,
          "No message available to react to",
        );
        const existing = Array.isArray(target.meta.reactions)
          ? target.meta.reactions.filter(
              (item: unknown): item is string => typeof item === "string",
            )
          : [];
        const reactions = existing.includes(a.emoji)
          ? existing
          : [...existing, a.emoji].slice(-8);
        s.updateMessage(target.id, target.status, { reactions });
        return { ok: true, emoji: a.emoji };
      },
    );
  }

  const listTitles = {
    task: ["tasks", "task"],
    commitment: ["commitments", "commitment"],
    schedule: ["schedules", "schedule"],
    rule: ["rules", "rule"],
    skill: ["skills", "skill"],
  } as const;
  for (const kind of conversationListIds) {
    if (
      kind === "skill" &&
      !learningCapabilities(s.prefs()["learning.mode"]).execute
    )
      continue;
    const [plural, singular] = listTitles[kind];
    expose(
      kind + "_list",
      kind === "task"
        ? "List tasks created from this conversation."
        : kind === "skill"
          ? "List shared skills."
          : kind === "rule"
            ? "List behavior tree rules."
            : `List ${plural} in this conversation.`,
      {},
      () =>
        (kind === "rule"
          ? work.tree.rules().slice(0, 40)
          : s.all(kind, kind === "skill" ? undefined : conversationId, 40)
        ).map((row) =>
          kind === "task"
            ? taskView(row, s.prefs().timezone)
            : kind === "skill"
              ? skillSummaryForAgent(row)
              : sanitize(row),
        ),
    );
    expose(
      kind + "_get",
      kind === "skill"
        ? "Get one skill by ID, including source for program skills."
        : `Get one ${singular} by ID.`,
      { id },
      (a) => {
        const row =
          kind === "task"
            ? own(a.id, "task")
            : kind === "skill"
              ? s.need(a.id, "skill")
              : kind === "rule"
                ? s.need(a.id, "rule")
                : own(a.id, kind);
        if (kind === "schedule")
          return {
            ...row,
            occurrences: s
              .all("occurrence", conversationId)
              .filter((occurrence) => occurrence.scheduleId === row.id)
              .sort((left, right) => right.at - left.at)
              .slice(0, 50)
              .map(({ at, outcome, status }) => ({ at, outcome, status })),
          };
        return kind === "task"
          ? taskView(row, s.prefs().timezone)
          : kind === "skill"
            ? skillForAgent(row)
            : row;
      },
    );
  }

  expose(
    "memory_search",
    "Search memories visible in this conversation.",
    queryInput,
    (a) => {
      const page = work.memory.recall(conversationId, a);
      return { total: page.total, items: page.items.map(memoryForAgent) };
    },
  );
  expose(
    "memory_get",
    "Read a memory by address, key or ID.",
    { id: text, includeArchive },
    (a) =>
      memoryForAgent(work.memory.get(conversationId, a.id, a.includeArchive)),
  );
  expose(
    "notify_owner",
    "Leave a message for the user.",
    { title: text, body: text },
    (a) =>
      s.inbox(conversationId, a.title, a.body, {
        links: [
          {
            kind: "conversation",
            conversationId,
            label: "前往对话",
          },
        ],
      }),
  );

  if (writable) {
    expose(
      "memory_propose",
      "Submit a new durable memory or propose a revision to an existing key for user confirmation; changes take effect once confirmed.",
      memoryInput,
      (a) => work.memory.add(conversationId, a, run.runId),
    );
    expose(
      "commitment_set",
      "Record an open commitment.",
      { title: text, next: text.optional().describe("Next step") },
      (a) => s.put("commitment", { conversationId, ...a, status: "active" }),
    );
    expose(
      "intention_create",
      "Schedule a follow-up intention by future ms timestamp or event name.",
      intentionInput,
      (a) => intend(s, conversationId, a),
    );
    expose("intention_list", "List follow-up intentions.", {}, () =>
      s.all("intention", conversationId, 40),
    );
    expose("intention_cancel", "Stop a follow-up intention.", { id }, (a) =>
      cancelIntention(s, conversationId, a.id),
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
    const entryFields = {
      target: taskTarget.optional(),
      until: text.nullable().optional(),
      note: z.string().optional(),
      zone: text.optional(),
      repeat: z.enum(repeats).optional(),
      scheduleKind: z
        .enum(scheduleKinds)
        .optional()
        .describe(
          "reminder sends a notification only; task wakes the assistant to execute when due",
        ),
    };
    expose(
      "schedule_create",
      "Create a schedule (reminder or scheduled task) with ISO start and optional end.",
      { title: text, when: text, ...entryFields },
      (a) => saveEntry(s, conversationId, { ...a, at: a.when }, "agent"),
    );
    expose(
      "schedule_update",
      "Edit your own reminder.",
      { id, when: text.optional(), title: text.optional(), ...entryFields },
      (a) =>
        saveEntry(
          s,
          conversationId,
          { ...a, at: a.when },
          "agent",
          own(a.id, "schedule"),
        ),
    );
    expose(
      "schedule_cancel",
      "Move your reminder to recently deleted.",
      { id },
      (a) => removeEntry(s, own(a.id, "schedule"), conversationId, "agent"),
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
        recordOutcome(
          s,
          own(a.id, "schedule"),
          conversationId,
          "agent",
          a.at,
          a.outcome,
        ),
    );
  }

  const projects = () =>
    s.all("project").map((project) => ({
      id: project.id,
      title: project.title,
      directory: project.directory,
      projectKind: project.projectKind,
      linked: run.projectId === project.id,
      current: !!project.binding && run.projectId === project.id,
    }));
  expose("project_list", "List available projects.", {}, projects);
  expose("project_get", "Get a project by ID.", { id }, (a) => {
    const project = projects().find((row) => row.id === a.id);
    ensure(project, "Select an available project");
    return project;
  });

  if (run.capability.createTasks) {
    for (const [name, description] of [
      ["task_update", "Change a task's title."],
      ["task_start", "Start a task that has not started yet."],
      [
        "task_send",
        "Send a follow-up requirement to a task, answer its question, or continue it.",
      ],
      ["task_cancel", "Cancel a task."],
    ] as const) {
      expose(
        name,
        description,
        name === "task_update"
          ? { id, title: text }
          : name === "task_send"
            ? { id, note: text.describe("Requirement or answer") }
            : { id },
        (a) => {
          const task = own(a.id, "task");
          if (name === "task_update")
            return taskView(
              s.patch(task.id, { title: a.title }),
              s.prefs().timezone,
            );
          if (name === "task_cancel")
            return taskView(
              work.tasks.control(task.id, "cancel"),
              s.prefs().timezone,
            );
          if (name === "task_start")
            return taskView(
              work.tasks.control(task.id, "start"),
              s.prefs().timezone,
            );
          return taskView(
            work.tasks.control(task.id, "send", a),
            s.prefs().timezone,
          );
        },
      );
    }
  }

  expose(
    "agent_list",
    "List assistant IDs for agent nodes; background=true limits to background-capable assistants.",
    { background: z.boolean().optional().describe("Background-capable only") },
    (args) => work.runtime.agents(args.background),
  );

  if (run.capability.openConversations) {
    const related = () =>
      s
        .all("conversation")
        .filter(
          (row) =>
            row.id === conversationId ||
            (row.by === "agent" && row.parentId === conversationId),
        );
    expose(
      "conversation_list",
      "List conversations you created or manage.",
      {},
      () =>
        related().map((row) => ({
          id: row.id,
          title: row.title,
          parentId: row.parentId,
        })),
    );
    expose("conversation_get", "Get conversation details.", { id }, (a) => {
      const row = related().find((item) => item.id === a.id);
      ensure(row, "No access to this conversation");
      return {
        id: row.id,
        title: row.title,
        parentId: row.parentId,
        archived: row.archived,
        projectId: row.projectId,
        workspaceMode: row.workspaceMode,
      };
    });
    const delegate = (target: string, goal: string) => {
      const triggerId = uid("manual");
      const execution = dispatchTask(work, target, {
        goal,
        trigger: { kind: "manual", sourceId: triggerId },
        triggerId,
        target: "current",
        source: "delegate",
      });
      work.scheduleDrain();
      return {
        messageId: execution.messageId,
        runId: execution.id,
        taskId: execution.taskId,
        conversationId: target,
      };
    };
    expose(
      "open_conversation",
      "Fork this conversation in its project. Start blank, include messages through a point, or select specific messages.",
      {
        title: text,
        workspaceMode: z.enum(["shared", "isolated"]).default("shared"),
        fork: forkSelection.optional(),
        prompt: text.optional().describe("Initial prompt"),
      },
      async (args) => {
        ensure(related().length <= 8, "Conversation limit reached");
        const input = {
          title: args.title,
          workspaceMode: args.workspaceMode,
          forkFrom: { conversationId, ...args.fork },
          backend: conversation.backend,
        };
        const prepared = await conversations.prepareIsolated(input);
        try {
          return s.tx(() => {
            ensure(related().length <= 8, "Conversation limit reached");
            const created = conversations.new(input, "agent", prepared);
            const assignment = args.prompt
              ? delegate(created.id, args.prompt)
              : undefined;
            return {
              ...assignment,
              conversationId: created.id,
              id: created.id,
              title: created.title,
              parentId: created.parentId,
              projectId: created.projectId,
              workspaceMode: created.workspaceMode,
            };
          });
        } catch (error) {
          if (prepared) work.workspaces.release(prepared.workspaceId);
          throw error;
        }
      },
    );
    for (const [name, description] of [
      [
        "conversation_note",
        "Leave a system note in a conversation you created.",
      ],
      [
        "conversation_send",
        "Send a delegated request to a conversation you created.",
      ],
    ] as const)
      expose(name, description, { id, text }, (a) => {
        ensure(
          a.id !== conversationId && related().some((row) => row.id === a.id),
          "Not allowed to forward to this conversation",
        );
        return name === "conversation_note"
          ? messageForAgent(
              s.add(a.id, "system", a.text, { from: conversationId }),
            )
          : delegate(a.id, a.text);
      });
  }
}
