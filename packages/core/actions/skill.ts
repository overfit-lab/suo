import { requireSkillGrant } from "../../skills/index.ts";
import { ensure, uid } from "../../storage/index.ts";
import type { ActionContext, ActionHandler } from "./types.ts";

async function verify({ core, args, id, need }: ActionContext) {
  const skill = need("skill");
  const receipt = uid("skillRun");
  const result = await core.skills.execute(id, args.input, undefined, {
    trial: true,
    receipt,
  });
  ensure(result.status === "ok", "未通过验证");
  return { result, hash: skill.hash, run: receipt };
}

function confirm({ core, args, id, need }: ActionContext) {
  const skill = need("skill");
  const proof = core.s.need(args.run, "skillRun");
  ensure(
    proof.skill === id &&
      proof.hash === skill.hash &&
      proof.trial &&
      !proof.counted &&
      proof.status === "completed",
    "试运行结果失效",
  );
  return core.s.tx(() => {
    core.s.patch(proof.id, { counted: true, passed: !!args.passed });
    return core.skills.verify(id, !!args.passed, proof.id);
  });
}

function enable({ core, need }: ActionContext) {
  const skill = need("skill");
  requireSkillGrant(skill);
  ensure(
    !skill.program || skill.status === "effective",
    "请先通过自测和实际核验",
  );
  return core.s.patch(skill.id, { enabled: true, status: "effective" });
}

function rollback({ core, args, need }: ActionContext) {
  const skill = need("skill");
  const old = core.s
    .all("skill")
    .find(
      (item) => item.skillId === skill.skillId && item.version === args.version,
    );
  ensure(old?.status === "effective", "缺少已核验的旧版本");
  requireSkillGrant(old);
  core.s.patch(skill.id, { enabled: false });
  return core.s.patch(old.id, { enabled: true });
}

export const skillActions: Record<string, ActionHandler> = {
  "skill.add": ({ core, chat, args, id }) =>
    core.skills.learn(chat, args.skill, id, "owner"),
  "skill.delete": ({ core, chat, id, expectedRevision }) =>
    core.skills.remove(chat, id, expectedRevision),
  "skill.test": ({ core, need }) => core.skills.test(need("skill").id),
  "skill.verify": verify,
  "skill.confirm": confirm,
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
