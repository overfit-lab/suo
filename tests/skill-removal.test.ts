import test from "node:test";
import assert from "node:assert/strict";
import { action } from "../packages/core/commands.ts";
import { registry } from "./tools.ts";
import { uid } from "../packages/storage/index.ts";
import { fixture } from "./fixture.ts";

const draft = {
  title: "笔记",
  description: "整理笔记",
  program: "export function main(){return {status:'ok',data:'ok'}}",
  test: "export function main(){return true}",
};

test("skill deletion requires the current revision and disables referencing rules", async (t) => {
  const { core } = fixture(t);
  const first = await core.skills.learn("main", draft);
  await core.skills.learn("main", { ...draft, description: "整理笔记和标签" }, first.id);
  await assert.rejects(
    action(core, "main", "skill.delete", {
      id: first.id,
      expectedRevision: first.revision,
    }),
    /updated|refresh/i,
  );
  const current = core.s.need(first.id);
  assert.equal(current.versions.length, 2);
  const rule = core.tree.save("main", "整理规则", {
    on: "message.received",
    root: {
      type: "sequence",
      children: [{ type: "skill", skillId: first.id }],
    },
  });
  await action(core, "main", "skill.delete", {
    id: first.id,
    expectedRevision: current.revision,
  });
  assert.equal(core.s.get(first.id), undefined);
  assert.equal(core.s.need(rule.id).enabled, false);
  assert.equal(core.s.all("skill").length, 0);
});

test("agent skill removal is approval-gated and deletes the whole skill", async (t) => {
  const { core } = fixture(t);
  const tools = registry(core, "main", uid(), AbortSignal.timeout(10000));
  const skill = await core.skills.learn("main", draft);
  const remove = tools.skill_remove.call({ id: skill.id });
  const [deniedApproval] = core.s.byStatus("approval", "pending");
  assert.match(deniedApproval.title, /笔记/);
  await core.decide(
    deniedApproval.id,
    false,
    deniedApproval.hash,
    deniedApproval.revision,
  );
  await assert.rejects(remove);
  assert.ok(core.s.get(skill.id));
  const allowed = tools.skill_remove.call({ id: skill.id });
  const [approval] = core.s.byStatus("approval", "pending");
  await core.decide(approval.id, true, approval.hash, approval.revision);
  await allowed;
  assert.equal(core.s.get(skill.id), undefined);
});
