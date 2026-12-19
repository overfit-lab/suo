import test from "node:test";
import assert from "node:assert/strict";
import { action } from "../packages/core/commands.ts";
import { registry } from "../packages/tools/index.ts";
import { uid } from "../packages/storage/index.ts";
import { fixture } from "./fixture.ts";

const draft = { title: "笔记", description: "整理笔记" };

test("skill deletion respects chat ownership, current version and rule references", async (t) => {
  const { core } = fixture(t);
  const first = core.skills.learn("main", {
    ...draft,
    program: "export function main(){}",
    test: "export function main(){return true}",
  });
  const second = core.skills.learn("main", draft, first.id);
  const other = core.skills.learn("main", draft);
  const ref = { id: second.id, expectedRevision: second.revision };
  const peer = core.chats.new({ title: "另一个聊天" });
  await assert.rejects(action(core, peer.id, "skill.delete", ref), /当前聊天/);
  await assert.rejects(
    action(core, "main", "skill.delete", {
      id: first.id,
      expectedRevision: first.revision,
    }),
    /已变更/,
  );
  await assert.rejects(
    action(core, "main", "skill.delete", { id: second.id }),
    /已变更/,
  );
  const rule = core.tree.save("main", "整理规则", {
    on: "message.received",
    root: {
      type: "sequence",
      children: [{ type: "skill", skillId: first.id, version: first.version }],
    },
  });
  await assert.rejects(action(core, "main", "skill.delete", ref), /整理规则/);
  core.tree.remove("main", rule.id, rule.revision, true);
  await action(core, "main", "skill.delete", ref);
  assert.deepEqual(
    core.s.all("skill").map((row) => row.id),
    [other.id],
  );
});

test("agent approval covers all skill versions and expires on a new version", async (t) => {
  const { core } = fixture(t);
  const tools = registry(core, "main", uid(), AbortSignal.timeout(10000));
  const first = core.skills.learn("main", draft);
  const remove = ({ id, revision }: typeof first) =>
    tools.skill_remove.call({ id, revision });
  const decide = (allow: boolean) => {
    const [approval] = core.s.byStatus("approval", "pending");
    assert.match(approval.title, /笔记/);
    return core.decide(approval.id, allow, approval.hash, approval.revision);
  };
  const denied = remove(first);
  await decide(false);
  await assert.rejects(denied, /授权/);
  const stale = remove(first);
  const next = core.skills.learn("main", draft, first.id);
  await decide(true);
  await assert.rejects(stale, /已变更/);
  const allowed = remove(next);
  await decide(true);
  await allowed;
  assert.equal(core.s.all("skill").length, 0);
});
