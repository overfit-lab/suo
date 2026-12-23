import { activeVersion } from "../../skills/definition.ts";
import { ensure } from "../../storage/index.ts";
import type { ActionContext, ActionHandler } from "./types.ts";

function enable({ core, need }: ActionContext) {
  const skill = need("skill");
  ensure(skill.activeVersion != null, "请先批准该技能");
  ensure(skill.status !== "proposed", "请先批准该技能");
  const version = activeVersion(skill);
  ensure(
    version?.kindName !== "program" || !!version?.tested?.ok,
    "请先通过自测",
  );
  return core.s.patch(skill.id, { enabled: true });
}

export const skillActions: Record<string, ActionHandler> = {
  "skill.add": ({ core, conversationId, args, id, expectedRevision }) => {
    if (id) {
      const current = core.s.need(id, "skill");
      ensure(
        !expectedRevision || current.revision === expectedRevision,
        "数据已变更",
        409,
      );
    }
    return core.skills.learn(
      conversationId,
      args.skill ?? args,
      id || undefined,
      "owner",
    );
  },
  "skill.delete": ({ core, id, expectedRevision }) =>
    core.skills.remove(id, expectedRevision || undefined),
  "skill.approve": ({ core, conversationId, need }) =>
    core.skills.approve(conversationId, need("skill").id),
  "skill.trial": ({ core, conversationId, args, need }) =>
    core.skills.execute(
      conversationId,
      need("skill").id,
      args.input,
      undefined,
      { trial: true },
    ),
  "skill.enable": enable,
  "skill.disable": ({ core, need }) =>
    core.s.patch(need("skill").id, { enabled: false }),
  "skill.rollback": ({ core, args, need }) =>
    core.skills.rollback(
      need("skill").id,
      typeof args.version === "number" && args.version > 0
        ? args.version
        : Number(args.version) > 0
          ? Number(args.version)
          : undefined,
    ),
};
