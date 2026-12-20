import { validateSkills } from "../behavior/skillNodes.ts";
import { eventNames, learningCapabilities } from "../contracts/policies.ts";
import { ruleGuide, tick, validateTree } from "../behavior/index.ts";
import { skillSchema } from "../skills/index.ts";
import { z } from "zod";
import type { Life } from "../core/life.ts";
import { ensure } from "../storage/index.ts";
import { type Expose, text, id, obj } from "./index.ts";
export function learningTools(
  work: Life,
  chat: string,
  runId: string,
  expose: Expose,
) {
  const { s } = work;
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
          agent: z
            .string()
            .min(1)
            .nullable()
            .describe("Assistant ID; null inherits"),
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
        ensure(
          learningCapabilities(s.prefs()["learning.mode"]).author,
          "学习已暂停",
        );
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
        chat,
        a.id,
        "check",
        { input: a.input, result: a.result },
        active,
      ),
  );
}
