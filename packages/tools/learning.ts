import { preview } from "../behavior/replay.ts";
import { treeEdit } from "../contracts/tree.ts";
import { validateSkills } from "../behavior/skillNodes.ts";
import { thresholds } from "../contracts/learning.ts";
import { learningCapabilities } from "../contracts/policies.ts";
import { ruleGuide, validateTree } from "../behavior/index.ts";
import {
  modelApprovalTypeNames,
  modelBranchNames,
  modelComparisonNames,
  modelConversationListNames,
  modelEventNames,
  modelLearningNodeNames,
  modelOperationNames,
  modelProviderNames,
  modelStopTargetNames,
} from "../behavior/modelNames.ts";
import { ruleForAgent } from "../behavior/root.ts";
import { skillSummaryForAgent } from "../context/agentView.ts";
import { skillGuide, skillSchema } from "../skills/definition.ts";
import { z } from "zod";
import type { Life } from "../core/life.ts";
import type { RunContext } from "../contracts/run.ts";
import { ensure } from "../storage/index.ts";
import { type Expose, text, id, obj } from "./index.ts";

export function learningTools(
  work: Life,
  run: RunContext,
  expose: Expose,
) {
  const { s } = work;
  const conversationId = run.conversationId ?? "main";
  expose(
    "tree_get",
    "View the behavior tree, built-in events and rules visible to this conversation.",
    {},
    () => ({
      ...work.tree.forAgent(conversationId),
      events: modelEventNames,
      operations: modelOperationNames,
      branches: modelBranchNames,
      stopTargets: modelStopTargetNames,
      lists: modelConversationListNames,
      providers: modelProviderNames,
      comparisons: modelComparisonNames,
      learningNodes: modelLearningNodeNames,
      approvalTypes: modelApprovalTypeNames,
      guide: ruleGuide,
    }),
    { read: true },
  );
  expose(
    "rule_simulate",
    "Preview a rule in the full tree with sample event facts. Supply definition or root (on defaults to event.kind or message.received), optionally the ID of a rule to replace, and event facts; returns the simulated result, before and after traces, and whether effects changed.",
    {
      definition: obj.optional(),
      root: obj.optional(),
      id: id.optional(),
      event: obj,
    },
    (a) =>
      preview(
        s,
        conversationId,
        a.definition ?? {
          on: a.event.kind ?? "message.received",
          root: a.root,
        },
        { event: a.event, action: a.event.action },
        a.id,
      ),
    { read: true },
  );
  if (!run.capability.writeIdentity || run.authority === "other") return;
  const learning = learningCapabilities(s.prefs()["learning.mode"]);
  if (learning.author) {
    if (learning.execute)
      expose(
        "tree_edit",
        "Edit any editable behavior tree node with the current root revision from tree_get.",
        {
          id,
          revision: z.number().int().nonnegative(),
          edit: obj.describe(
            "guard (when), update (node fields/type/when), add (node under composite), remove, wrap (type and title), unwrap, or move (parent and index)",
          ),
        },
        (args) => {
          const current = learningCapabilities(s.prefs()["learning.mode"]);
          ensure(current.author && current.execute, "Enable automatic learning first");
          const result = work.tree.edit(
            args.id,
            treeEdit.parse(args.edit),
            args.revision,
            conversationId,
          );
          return { revision: result.version, nodeId: result.nodeId };
        },
        { effect: "send", approval: "更改全局行为树分支或触发条件" },
      );
    if (conversationId === "main")
      expose(
      "tree_set_learning",
      "Set shared learning thresholds using all limits and the root revision from tree_get.",
      { revision: z.number().int().nonnegative(), limits: thresholds },
      (a) => {
        ensure(
          learningCapabilities(s.prefs()["learning.mode"]).author,
          "Learning is paused",
        );
        const result = work.tree.setLimits(a.limits, a.revision);
        return { revision: result.version, limits: result.limits };
      },
      { effect: "send", approval: "更改全局经验整理和规则提炼条件" },
    );
    if (learning.execute && conversationId === "main")
      expose(
        "tree_set_agent",
        "Set the built-in assistant node shared by all conversations.",
        {
          id: id.describe("Node ID from tree_get"),
          revision: z.number().int().nonnegative().describe("Root revision"),
          agent: z
            .string()
            .min(1)
            .nullable()
            .describe("Assistant ID; null inherits"),
        },
        (args) => {
          const current = learningCapabilities(s.prefs()["learning.mode"]);
          ensure(current.author && current.execute, "Enable automatic learning first");
          const result = work.tree.setAgent(args.id, args.agent, args.revision);
          return { revision: result.version };
        },
        {
          effect: "send",
          approval: (args) => {
            const input = z
              .object({ agent: z.string().nullable() })
              .parse(args);
            return `更改全局助手设置，${input.agent ? `将相关内容交给 ${input.agent}` : "恢复跟随对话或任务"}`;
          },
        },
      );
    expose(
      "tree_evolve",
      "Create or replace a Life-level behavior tree rule; definition structure is in the guide from tree_get. Updating needs id, revision and the full definition.",
      {
        title: text,
        definition: obj.describe("See guide from tree_get"),
        id: id.optional().describe("Rule ID"),
        revision: z.number().optional().describe("Rule revision"),
      },
      (a) =>
        ruleForAgent(
          work.tree.save(
            conversationId,
            a.title,
            a.definition,
            a.id,
            a.revision,
            false,
          ),
        ),
        {
          effect: (args) => {
            const definition = obj.parse(args.definition);
            const agents = validateTree(definition.root, "simulation");
            return agents.size || conversationId !== "main"
              ? "send"
              : "change";
          },
          approval: (args) => {
            const definition = obj.parse(args.definition);
            const agents = validateTree(definition.root, "simulation");
            validateSkills(s, definition.root);
            const title = String(args.title ?? "");
            if (agents.size)
              return `允许规则「${title}」将相关内容交给 ${[...agents].join("、")}？`;
            if (conversationId !== "main")
              return `允许修改全局行为树规则「${title}」？`;
          },
        },
    );
    expose(
      "tree_remove",
      "Delete one rule and its child nodes from the behavior tree.",
      {
        id: id.describe("Rule ID"),
        revision: z.number().int().positive().describe("Current revision"),
      },
      (a) => work.tree.remove(conversationId, a.id, a.revision, false),
      {
        effect: "delete",
        approval: (args) => {
          const input = z
            .object({ id: z.string(), revision: z.number() })
            .parse(args);
          const rule = work.tree.deletionTarget(
            conversationId,
            input.id,
            input.revision,
            false,
          );
          return `删除规则「${rule.title}」及其全部子节点`;
        },
      },
    );
    expose(
      "skill_remove",
      "Delete all versions of one shared skill. Use the latest version's id and revision from skill_list.",
      { id, revision: z.number().int().positive() },
      (a) => {
        ensure(
          learningCapabilities(s.prefs()["learning.mode"]).author,
          "Learning is paused",
        );
        return work.skills.remove(a.id, a.revision);
      },
      {
        effect: "delete",
        approval: (args) => {
          const input = z
            .object({ id: z.string(), revision: z.number() })
            .parse(args);
          const { skill, ids } = work.skills.deletionTarget(
            input.id,
            input.revision,
          );
          return `删除技能「${skill.title}」的全部 ${ids.size} 个版本`;
        },
      },
    );
    expose(
      "skill_learn",
      `Submit an instruction or program skill. ${skillGuide} Use priorId to create a new version of an existing skill.`,
      {
        ...skillSchema.shape,
        priorId: id
          .optional()
          .describe("Existing skill version ID to create a new version for"),
      },
      (a) =>
        skillSummaryForAgent(
          work.skills.learn(conversationId, a, a.priorId, run.runId),
        ),
    );
  }
  if (!learning.execute) return;
  expose("skill_test", "Run a skill's test.", { id }, async (a, active) =>
    skillSummaryForAgent(
      await work.skills.test(conversationId, a.id, active),
    ),
  );
  expose(
    "skill_run",
    "Run a program skill or trial a version pending verification.",
    { id, input: obj },
    (a, active) =>
      work.skills.execute(conversationId, a.id, a.input, active, {
        trial: !s.need(a.id, "skill").enabled,
        runId: run.runId,
      }),
  );
  expose(
    "skill_check",
    "Verify independently with this version's checker.",
    { id, input: obj, result: obj },
    (a, active) =>
      work.skills.run(
        conversationId,
        a.id,
        "check",
        { input: a.input, result: a.result },
        active,
      ),
  );
}
