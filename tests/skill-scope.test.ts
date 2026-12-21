import { tmpdir } from "node:os";
import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { authorizeSkill, fixture } from "./fixture.ts";
import { action } from "../packages/core/commands.ts";
import { registry } from "../packages/tools/index.ts";
import { uid } from "../packages/storage/index.ts";

const draft = {
  title: "读取项目",
  description: "读取项目名称",
  program: `import { readFileSync } from "node:fs"; export async function main(){const text=readFileSync("name.txt","utf8");return {status:"ok",data:text}}`,
  test: "export function main(){return true}",
};
const spec = (id: string) => ({
  on: "schedule.due",
  root: { type: "skill", skillId: id, version: 1 },
});
test("shared skills follow the calling project, including discovery, receipts and revisions", async (t) => {
  const { core } = fixture(t);
  const folder = mkdtempSync(join(tmpdir(), "skill-project-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  writeFileSync(join(folder, "name.txt"), "project-only");
  const project = await action(core, "main", "project.add", {
    title: "工作目录",
  });
  await action(core, "main", "project.bind", {
    id: project.id,
    confirmed: true,
    directory: folder,
  });
  const chat = core.chats.new({ work_in: project.id }).id;
  const origin = core.chats.new({});
  const skill = core.skills.learn(origin.id, draft);
  core.s.patch(origin.id, { archived: true });
  const tools = registry(core, chat, uid(), t.signal);
  assert.ok(
    (await tools.skill_list.call({})).some(
      (row: { id: string }) => row.id === skill.id,
    ),
  );
  assert.equal(
    (await tools.skill_get.call({ id: skill.id })).program,
    draft.program,
  );
  await authorizeSkill(core, skill.id);
  await tools.skill_test.call({ id: skill.id });
  const result = await action(core, chat, "skill.trial", {
    id: skill.id,
    input: {},
  });
  assert.equal(result.data, "project-only");
  assert.equal(core.s.all("skillRun")[0].chat, chat);
  assert.equal(core.s.all("skillTest")[0].chat, chat);
  assert.equal(core.s.need(skill.id).enabled, false);
  const revised = await tools.skill_learn.call({ ...draft, priorId: skill.id });
  assert.equal(core.s.need(revised.id).skillId, skill.skillId);
  assert.equal(revised.version, 2);
  await assert.rejects(
    core.skills.run(chat, revised.id, "program", {}),
    /[Aa]uthoriz/,
  );
});

test("preview, save, enable and runtime reject broken references while owner rules stay under user control", async (t) => {
  const { core, restart } = fixture(t);
  const instructions = core.skills.learn("main", {
    title: "说明",
    description: "提示",
  });
  const invalid = spec(instructions.id);
  const tools = registry(core, "main", uid(), t.signal);
  await assert.rejects(
    tools.rule_simulate.call({ root: invalid.root, event: {} }),
    /程序版本/,
  );
  await assert.rejects(
    action(core, "main", "rule.preview", { spec: invalid }),
    /程序版本/,
  );
  assert.throws(() => core.tree.save("main", "说明", invalid), /程序版本/);
  const skill = core.skills.learn("main", draft);
  const learned = core.tree.save(
    "main",
    "自动",
    spec(skill.id),
    undefined,
    undefined,
    false,
  );
  const owner = core.tree.save("main", "手动", spec(skill.id));
  core.s.del(skill.id);
  await core.fire("main", { kind: "schedule.due", id: uid(), title: "触发" });
  assert.equal(core.s.need(learned.id).enabled, false);
  assert.equal(core.s.need(owner.id).enabled, true);
  await assert.rejects(
    action(core, "main", "rule.enable", { id: learned.id }),
    /程序版本/,
  );
  const another = core.skills.learn("main", draft);
  const broken = core.tree.save(
    "main",
    "启动检查",
    spec(another.id),
    undefined,
    undefined,
    false,
  );
  core.s.patch(another.id, { archived: true });
  const next = await restart();
  assert.equal(next.s.need(broken.id).enabled, false);
  assert.equal(next.s.need(owner.id).enabled, true);
});

test("temporary refusal counts against the learned rule only after repeated failures", async (t) => {
  const { core } = fixture(t);
  const skill = core.skills.learn("main", draft);
  const rule = core.tree.save(
    "main",
    "自动",
    spec(skill.id),
    undefined,
    undefined,
    false,
  );
  for (let attempt = 1; attempt <= 3; attempt++) {
    await core.fire("main", { kind: "schedule.due", id: uid(), title: "触发" });
    assert.equal(core.s.need(rule.id).enabled, attempt < 3);
  }
});
