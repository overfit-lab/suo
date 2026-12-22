import { tmpdir } from "node:os";
import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { authorizeSkill, fixture } from "./fixture.ts";
import { action } from "../packages/core/commands.ts";
import { registry } from "./tools.ts";
import { uid } from "../packages/storage/index.ts";

const draft = {
  title: "读取项目",
  description: "读取项目名称",
  program: `import { readFileSync } from "node:fs"; export async function main(){const text=readFileSync("name.txt","utf8");return {status:"ok",data:text}}`,
  test: "export function main(){return true}",
};
const spec = (id: string) => ({
  on: "schedule.due",
  root: { type: "skill", skillId: id },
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
  const chat = core.conversations.new({ projectId: project.id }).id;
  const origin = core.conversations.new({});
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
  assert.equal(core.s.all("skillRun")[0].conversationId, chat);
  assert.equal(core.s.all("skillTest")[0].conversationId, chat);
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
    /程序技能/,
  );
  await assert.rejects(
    action(core, "main", "rule.preview", { spec: invalid }),
    /程序技能/,
  );
  assert.throws(() => core.tree.save("main", "说明", invalid), /程序技能/);
  const skill = core.skills.learn("main", draft);
  const learned = core.tree.save(
    "main",
    "自动",
    spec(skill.skillId),
    undefined,
    undefined,
    false,
  );
  const owner = core.tree.save("main", "手动", spec(skill.skillId));
  core.s.del(skill.id);
  await core.fire("main", { kind: "schedule.due", id: uid(), title: "触发" });
  assert.equal(core.s.need(learned.id).enabled, false);
  assert.equal(core.s.need(owner.id).enabled, true);
  await assert.rejects(
    action(core, "main", "rule.enable", { id: learned.id }),
    /程序技能/,
  );
  const another = core.skills.learn("main", draft);
  const broken = core.tree.save(
    "main",
    "启动检查",
    spec(another.skillId),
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
    spec(skill.skillId),
    undefined,
    undefined,
    false,
  );
  for (let attempt = 1; attempt <= 3; attempt++) {
    await core.fire("main", { kind: "schedule.due", id: uid(), title: "触发" });
    assert.equal(core.s.need(rule.id).enabled, attempt < 3);
  }
});

test("skill nodes track the active version across upgrades, rollbacks, migration, and hit counters keep rule revision stable", async (t) => {
  const { core, restart } = fixture(t);
  const v1 = core.skills.learn("main", {
    title: "版本测试",
    description: "返回版本号",
    program: `export async function main(){return {status:"ok",data:1}}`,
    test: "export function main(){return true}",
  });
  await authorizeSkill(core, v1.id);
  await core.skills.test("main", v1.id);
  await action(core, "main", "skill.enable", { id: v1.id });
  const rule = core.tree.save("main", "跑技能", spec(v1.skillId));
  assert.equal(rule.spec.root.skillId, v1.skillId);
  assert.equal("version" in rule.spec.root, false);

  const seenRuns = new Set<string>();
  const latestRun = (store: typeof core.s) => {
    const fresh = store.all("skillRun").filter((row) => !seenRuns.has(row.id));
    assert.ok(fresh.length >= 1, "expected at least one new skillRun");
    for (const row of fresh) seenRuns.add(row.id);
    return fresh;
  };

  const initialRevision = rule.revision;
  await core.fire("main", { kind: "schedule.due", id: uid(), title: "跑v1" });
  assert.deepEqual(
    latestRun(core.s).map((row) => row.skill),
    [v1.id],
  );
  assert.equal(core.s.need(rule.id).hits, 1);
  assert.equal(core.s.need(rule.id).revision, initialRevision);
  // Saving with the pre-hit expectedRevision still succeeds.
  const updated = core.tree.save(
    "main",
    "跑技能（改名）",
    rule.spec,
    rule.id,
    initialRevision,
  );
  assert.equal(updated.revision, initialRevision + 1);

  const v2 = core.skills.learn(
    "main",
    {
      title: "版本测试",
      description: "返回版本号2",
      program: `export async function main(){return {status:"ok",data:2}}`,
      test: "export function main(){return true}",
    },
    v1.id,
  );
  await authorizeSkill(core, v2.id);
  await core.skills.test("main", v2.id);
  await action(core, "main", "skill.enable", { id: v2.id });
  assert.equal(core.s.need(v1.id).enabled, false);
  assert.equal(core.s.need(v2.id).enabled, true);

  await core.fire("main", { kind: "schedule.due", id: uid(), title: "跑v2" });
  assert.deepEqual(
    latestRun(core.s).map((row) => row.skill),
    [v2.id],
  );

  await action(core, "main", "skill.rollback", { id: v2.id, version: 1 });
  assert.equal(core.s.need(v1.id).enabled, true);
  assert.equal(core.s.need(v2.id).enabled, false);
  await core.fire("main", { kind: "schedule.due", id: uid(), title: "回退跑v1" });
  assert.deepEqual(
    latestRun(core.s).map((row) => row.skill),
    [v1.id],
  );

  await action(core, "main", "skill.enable", { id: v2.id });
  const legacy = core.s.put("rule", {
    title: "旧版绑定规则",
    enabled: true,
    origin: "owner",
    version: 1,
    spec: {
      on: "schedule.due",
      phase: "event",
      parent: "dispatch",
      order: 100,
      root: { type: "skill", skillId: v1.id, version: 1 },
    },
  });
  const next = await restart();
  const migrated = next.s.need(legacy.id);
  assert.equal(migrated.spec.root.skillId, v1.skillId);
  assert.equal("version" in migrated.spec.root, false);
  await next.fire("main", { kind: "schedule.due", id: uid(), title: "迁移后跑v2" });
  const afterMigrate = latestRun(next.s);
  assert.ok(afterMigrate.length >= 1);
  assert.ok(afterMigrate.every((row) => row.skill === v2.id));
});
