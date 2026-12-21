import { authorizeSkill } from "./fixture.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./fixture.ts";
import { action } from "../packages/core/commands.ts";
import { uid } from "../packages/storage/index.ts";

const definition = {
  title: "命令回执",
  description: "读取命令运行结果",
  program: `export async function main(){
 const reply=await tools.bash({command:"printf 'command-result'"});
 return {status:"ok",data:reply.output}
 }`,
  test: `import {main as run} from './program.mjs';export async function main(){return (await run()).data==="command-result"}`,
  check: `export function main({result}){return result.data==="command-result"}`,
};
test("a reviewed Shell skill runs directly from the tree and grants stay on the reviewed version", async (ctx) => {
  const { core, restart } = fixture(ctx);
  const skill = core.skills.learn("main", definition);
  const grant = { id: skill.id, hash: skill.hash, confirmed: true };
  await assert.rejects(core.skills.test("main", skill.id), /[Aa]uthoriz/);
  assert.equal(core.s.all("operation").length, 0);
  await assert.rejects(
    action(core, "main", "skill.authorize", { ...grant, hash: "wrong" }),
  );
  const peer = core.chats.new({});
  await action(core, peer.id, "skill.authorize", grant);
  const tested = await core.skills.test("main", skill.id);
  assert.equal(tested.tested.ok, true, tested.tested.reason);
  await action(core, "main", "skill.enable", { id: skill.id });
  const revision = core.skills.learn("main", definition, skill.id);
  await assert.rejects(
    core.skills.run("main", revision.id, "program", {}),
    /[Aa]uthoriz/,
  );
  core.tree.save("main", "自动处理", {
    on: "schedule.due",
    root: { type: "skill", skillId: skill.id, version: skill.version },
  });
  const next = await restart();
  next.runtime.run = async () => assert.fail("unexpected model call");
  await next.fire(peer.id, { kind: "schedule.due", id: uid(), title: "执行" });
  assert.ok(
    next.s
      .all("skillRun")
      .some((row) => row.skill === skill.id && row.chat === peer.id),
  );
  assert.equal(next.s.messages(peer.id).length, 0);
  assert.equal(next.s.all("approval").length, 0);
  await action(next, "main", "skill.authorize", { ...grant, revoke: true });
  assert.equal(next.s.need(skill.id).enabled, false);
  await assert.rejects(
    next.skills.run("main", skill.id, "program", {}),
    /[Aa]uthoriz/,
  );
});
test("calculation skills have isolated state and access to reviewed command tools", async (ctx) => {
  const { core } = fixture(ctx);
  const skill = core.skills.learn("main", {
    ...definition,
    program: `export function main(){state.count=(state.count||0)+1;return [state.count,typeof process,typeof fetch,typeof tools.bash]}`,
  });
  await authorizeSkill(core, skill.id);
  for (const input of [1, 2])
    assert.deepEqual(
      await core.skills.run("main", skill.id, "program", input),
      [1, "undefined", "undefined", "function"],
    );
});
test("revoking Shell cancels an active command", async (ctx) => {
  const { core } = fixture(ctx);
  const skill = core.skills.learn("main", {
    ...definition,
    program: `export async function main(){return await tools.bash({command:"sleep 12"})}`,
  });
  const grant = { id: skill.id, hash: skill.hash, confirmed: true };
  await action(core, "main", "skill.authorize", grant);
  const started = Promise.withResolvers<void>();
  core.s.events.on("event", (row) => {
    if (core.s.get(row.ref)?.title === "bash") started.resolve();
  });
  const running = core.skills.run("main", skill.id, "program", {});
  await started.promise;
  await new Promise((resolve) => setTimeout(resolve, 60));
  await action(core, "main", "skill.authorize", { ...grant, revoke: true });
  await assert.rejects(running);
});

test("editing skill source saves a new version that later runs the edited program", async (ctx) => {
  const { core } = fixture(ctx);
  const original = {
    title: "换算",
    description: "旧程序",
    program: `export function main({value}){return {status:"ok",data:value*2}}`,
    test: "export function main(){return true}",
  };
  const skill = core.skills.learn("main", original);
  const approved = await authorizeSkill(core, skill.id);
  assert.deepEqual(
    await core.skills.run("main", skill.id, "program", { value: 3 }),
    {
      status: "ok",
      data: 6,
    },
  );
  const edited = await action(core, "main", "skill.add", {
    id: skill.id,
    expectedRevision: approved.revision,
    title: skill.title,
    skill: {
      ...original,
      program: `export function main({value}){return {status:"ok",data:value*10}}`,
    },
  });
  assert.equal(edited.skillId, skill.skillId);
  assert.equal(edited.version, skill.version + 1);
  assert.notEqual(edited.hash, skill.hash);
  assert.equal(edited.status, "proposed");
  assert.equal(edited.enabled, false);
  assert.equal(edited.tested, undefined);
  await authorizeSkill(core, edited.id);
  assert.deepEqual(
    await core.skills.run("main", edited.id, "program", { value: 3 }),
    {
      status: "ok",
      data: 30,
    },
  );
  assert.deepEqual(
    await core.skills.run("main", skill.id, "program", { value: 3 }),
    {
      status: "ok",
      data: 6,
    },
  );
});

test("edited Shell skills require fresh authorization and run their new command", async (ctx) => {
  const { core } = fixture(ctx);
  const skill = core.skills.learn("main", definition);
  await action(core, "main", "skill.authorize", {
    id: skill.id,
    hash: skill.hash,
    confirmed: true,
  });
  assert.equal((await core.skills.test("main", skill.id)).tested.ok, true);
  const current = core.s.need(skill.id);
  const edited = await action(core, "main", "skill.add", {
    id: skill.id,
    expectedRevision: current.revision,
    title: skill.title,
    skill: {
      ...definition,
      program: `export async function main(){\n const reply=await tools.bash({command:"printf 'edited-result'"});\n return {status:"ok",data:reply.output}\n }`,
      test: `import {main as run} from './program.mjs';export async function main(){return (await run()).data==="edited-result"}`,
      check: `export function main({result}){return result.data==="edited-result"}`,
    },
  });
  assert.equal(edited.sharedToolsGrant, undefined);
  assert.equal(edited.tested, undefined);
  assert.equal(edited.status, "proposed");
  await assert.rejects(core.skills.test("main", edited.id), /[Aa]uthoriz/);
  await assert.rejects(
    core.skills.run("main", edited.id, "program", {}),
    /[Aa]uthoriz/,
  );
  await action(core, "main", "skill.authorize", {
    id: edited.id,
    hash: edited.hash,
    confirmed: true,
  });
  const tested = await core.skills.test("main", edited.id);
  assert.equal(tested.tested.ok, true, tested.tested.reason);
  assert.equal(
    (await core.skills.run("main", edited.id, "program", {})).data,
    "edited-result",
  );
});
