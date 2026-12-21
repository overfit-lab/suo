import { requireSkillGrant } from "../../skills/definition.ts";
import { ensure } from "../../storage/index.ts";
import type { ActionContext, ActionHandler } from "./types.ts";

function enable({ core, need }: ActionContext) {
  const skill = need("skill");
  requireSkillGrant(skill);
  ensure(!skill.program || skill.tested?.ok, "请先通过自测");
  return core.s.patch(skill.id, { enabled: true, status: "effective" });
}

function rollback({ core, args, need }: ActionContext) {
  const skill = need("skill");
  const old = core.s
    .all("skill")
    .find(
      (item) => item.skillId === skill.skillId && item.version === args.version,
    );
  ensure(old?.status === "effective", "请选择已通过自测的旧版本");
  requireSkillGrant(old);
  core.s.patch(skill.id, { enabled: false });
  return core.s.patch(old.id, { enabled: true });
}

export const skillActions: Record<string, ActionHandler> = {
  "skill.add": ({ core, chat, args, id }) =>
    core.skills.learn(chat, args.skill, id, "owner"),
  "skill.delete": ({ core, id, expectedRevision }) =>
    core.skills.remove(id, expectedRevision),
  "skill.test": ({ core, chat, need }) =>
    core.skills.test(chat, need("skill").id),
  "skill.trial": ({ core, chat, args, need }) =>
    core.skills.execute(chat, need("skill").id, args.input, undefined, {
      trial: true,
    }),
  "skill.authorize": ({ core, args, id, need }) => {
    const skill = need("skill");
    ensure(
      skill.kindName === "program" &&
        args.hash === skill.hash &&
        args.confirmed === true,
      "请核对此版本的源码",
    );
    return core.s.patch(
      id,
      args.revoke
        ? { sharedToolsGrant: null, enabled: false }
        : { sharedToolsGrant: skill.hash },
    );
  },
  "skill.enable": enable,
  "skill.disable": ({ core, need }) =>
    core.s.patch(need("skill").id, { enabled: false }),
  "skill.rollback": rollback,
};
