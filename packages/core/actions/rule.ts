import { setRuleState } from "../../behavior/versions.ts";
import { validateSkills } from "../../behavior/skillNodes.ts";
import { blackboard } from "../../autonomy/index.ts";
import { preview as simulate } from "../../behavior/replay.ts";
import { ruleSchema } from "../../behavior/index.ts";
import { replay } from "../../behavior/replay.ts";
import { ensure } from "../../storage/index.ts";
import type { ActionContext, ActionHandler } from "./types.ts";

function preview({ core, conversationId, args }: ActionContext) {
  const spec = ruleSchema.parse(args.spec);
  return simulate(
    core.s,
    conversationId,
    spec,
    {
      ...blackboard(
        core.s,
        conversationId,
        Date.now(),
        core.live.has(conversationId),
      ),
      event: { ...(args.event as object), kind: spec.on },
      action: args.action,
    },
    typeof args.id === "string" ? args.id : undefined,
  );
}

function test({ core, args, need, conversationId }: ActionContext) {
  const rule = need("rule");
  const event = args.event as { action?: unknown } | undefined;
  return simulate(
    core.s,
    conversationId,
    rule.spec,
    {
      event: event ?? { kind: rule.spec.on, title: rule.title },
      action: event?.action,
    },
    rule.id,
  );
}

function rollback({ core, conversationId, args, id, need }: ActionContext) {
  const rule = need("rule");
  const old = core.s
    .all("ruleVersion")
    .find(
      (row) =>
        row.ruleId === id && row.version === Number(args.version),
    );
  ensure(old, "未找到旧版本");
  return core.tree.save(
    conversationId,
    old.title,
    old.spec,
    id,
    rule.revision,
    true,
  );
}

export const ruleActions: Record<string, ActionHandler> = {
  "rule.replay": ({ core, conversationId, args }) =>
    replay(
      core.s,
      conversationId,
      args.spec,
      typeof args.id === "string" ? args.id : undefined,
    ),
  "rule.preview": preview,
  "rule.test": test,
  "rule.rollback": rollback,
  "rule.save": ({ core, conversationId, args, id, expectedRevision }) =>
    core.tree.save(
      conversationId,
      String(args.title ?? ""),
      args.spec,
      id,
      expectedRevision || undefined,
      true,
    ),
  "rule.delete": ({ core, conversationId, id, expectedRevision }) =>
    core.tree.remove(
      conversationId,
      id,
      expectedRevision,
      true,
    ),
  "rule.enable": ({ core, need }) => {
    const rule = need("rule");
    validateSkills(core.s, rule.spec.root);
    return setRuleState(core.s, rule, true, {
      disabledReason: null,
      skillOutcomes: {},
    });
  },
  "rule.disable": ({ core, need }) =>
    setRuleState(core.s, need("rule"), false),
  "tree.edit": ({ core, conversationId, args, id, expectedRevision }) =>
    core.tree.edit(
      id,
      args.edit,
      expectedRevision,
      conversationId,
    ),
  "tree.toggle": ({ core, args, id, expectedRevision }) =>
    core.tree.toggle(id, Boolean(args.enabled), expectedRevision),
  "tree.agent": ({ core, args, id, expectedRevision }) =>
    core.tree.setAgent(
      id,
      typeof args.agent === "string" ? args.agent : null,
      expectedRevision,
      typeof args.model === "string" ? args.model : undefined,
      typeof args.effort === "string" ? args.effort : undefined,
    ),
  "tree.learning": ({ core, args, expectedRevision }) =>
    core.tree.setLimits(args.limits, expectedRevision),
  "tree.restore": ({ core, args, expectedRevision }) =>
    core.tree.restore(String(args.sha ?? ""), expectedRevision),
  "tree.reset": ({ core, expectedRevision }) =>
    core.tree.reset(expectedRevision),
};
