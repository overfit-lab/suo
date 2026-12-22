import { setRuleState } from "../../behavior/versions.ts";
import { validateSkills } from "../../behavior/skillNodes.ts";
import { blackboard } from "../../autonomy/index.ts";
import { preview as simulate } from "../../behavior/replay.ts";
import { ruleSchema } from "../../behavior/index.ts";
import { replay } from "../../events/index.ts";
import { ensure } from "../../storage/index.ts";
import type { ActionContext, ActionHandler } from "./types.ts";

function preview({ core, chat, args }: ActionContext) {
  const spec = ruleSchema.parse(args.spec);
  return simulate(
    core.s,
    chat,
    spec,
    {
      ...blackboard(core.s, chat, Date.now(), core.live.has(chat)),
      event: { ...args.event, kind: spec.on },
      action: args.action,
    },
    args.id,
  );
}
function test({ core, args, need, chat }: ActionContext) {
  const rule = need("rule");
  return simulate(
    core.s,
    chat,
    rule.spec,
    {
      event: args.event ?? { kind: rule.spec.on, title: rule.title },
      action: args.event?.action,
    },
    rule.id,
  );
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
  "rule.replay": ({ core, chat, args }) =>
    replay(core.s, chat, args.spec, args.id),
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
    return setRuleState(core.s, rule, true, {
      disabledReason: null,
      skillOutcomes: {},
    });
  },
  "rule.disable": ({ core, need }) => setRuleState(core.s, need("rule"), false),
  "tree.edit": ({ core, chat, args, id, expectedRevision }) =>
    core.tree.edit(id, args.edit, expectedRevision, chat),
  "tree.toggle": ({ core, args, id, expectedRevision }) =>
    core.tree.toggle(id, args.enabled, expectedRevision),
  "tree.agent": ({ core, args, id, expectedRevision }) =>
    core.tree.setAgent(
      id,
      args.agent,
      expectedRevision,
      args.model,
      args.effort,
    ),
  "tree.learning": ({ core, args, expectedRevision }) =>
    core.tree.setLimits(args.limits, expectedRevision),
  "tree.restore": ({ core, args, expectedRevision }) =>
    core.tree.restore(args.sha, expectedRevision),
  "tree.reset": ({ core, expectedRevision }) =>
    core.tree.reset(expectedRevision),
};
