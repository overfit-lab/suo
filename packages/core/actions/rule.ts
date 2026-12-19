import { validateSkills } from "../../behavior/skillNodes.ts";
import { blackboard } from "../../autonomy/index.ts";
import type { Node } from "../../behavior/index.ts";
import { ruleSchema, tick, validateTree } from "../../behavior/index.ts";
import { replay } from "../../events/index.ts";
import { ensure } from "../../storage/index.ts";
import type { ActionContext, ActionHandler } from "./types.ts";

function preview({ core, chat, args }: ActionContext) {
  const spec = ruleSchema.parse(args.spec);
  const root = spec.root as Node;
  validateTree(root, spec.phase);
  validateSkills(core.s, root);
  return tick(root, {
    ...blackboard(core.s, chat, Date.now(), core.live.has(chat)),
    event: { ...args.event, kind: spec.on },
    action: args.action,
  });
}

function test({ core, args, need }: ActionContext) {
  const rule = need("rule");
  validateSkills(core.s, rule.spec.root);
  return tick(rule.spec.root, {
    event: args.event || { kind: rule.spec.on, title: rule.title },
    action: args.event?.action,
  });
}

function rollback({ core, chat, args, id, need }: ActionContext) {
  const rule = need("rule");
  const old = core.s
    .all("ruleVersion")
    .find((row) => row.ruleId === id && row.version === args.version);
  ensure(old, "未找到旧版本");
  return core.tree.save(chat, old.title, old.spec, id, rule.revision, true);
}

export const ruleActions: Record<string, ActionHandler> = {
  "rule.replay": ({ core, chat, args }) => replay(core.s, chat, args.spec),
  "rule.preview": preview,
  "rule.test": test,
  "rule.rollback": rollback,
  "rule.save": ({ core, chat, args, id, expectedRevision }) =>
    core.tree.save(chat, args.title, args.spec, id, expectedRevision, true),
  "rule.delete": ({ core, chat, id, expectedRevision }) =>
    core.tree.remove(chat, id, expectedRevision, true),
  "rule.enable": ({ core, need }) => {
    const rule = need("rule");
    validateSkills(core.s, rule.spec.root);
    return core.s.patch(rule.id, {
      enabled: true,
      disabledReason: null,
      skillOutcomes: {},
    });
  },
  "rule.disable": ({ core, need }) =>
    core.s.patch(need("rule").id, { enabled: false }),
  "tree.toggle": ({ core, args, id, expectedRevision }) =>
    core.tree.toggle(id, args.enabled, expectedRevision),
  "tree.agent": ({ core, args, id, expectedRevision }) =>
    core.tree.setAgent(id, args.agent, expectedRevision),
};
