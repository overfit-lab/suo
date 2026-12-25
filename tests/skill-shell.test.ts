import { fixture } from "./fixture.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { action } from "../packages/core/commands.ts";
import { uid } from "../packages/storage/index.ts";

const definition = {
  title: "文本整理",
  description: "整理输入文本并返回结果",
  program: `export async function main(){
 return {status:"ok",data:"command-result"}
 }`,
  test: `import {main as run} from './program.mjs';export async function main(){return (await run()).data==="command-result"}`,
  check: `export function main({result}){return result.data==="command-result"}`,
};

test("a self-tested Shell skill runs directly from the tree across restarts", async (ctx) => {
  const { core, restart } = fixture(ctx);
  const skill = await core.skills.learn("main", definition);
  assert.equal(skill.status, "provisional");
  assert.equal(skill.enabled, true);
  const peer = core.conversations.new({});
  core.tree.save("main", "自动处理", {
    on: "schedule.due",
    root: { type: "skill", skillId: skill.id },
  });
  const next = await restart();
  next.runtime.run = async () => assert.fail("unexpected model call");
  await next.fire(peer.id, { kind: "schedule.due", id: uid(), title: "执行" });
  assert.ok(
    next.s
      .all("skillRun")
      .some(
        (row) =>
          row.skill === skill.id && row.conversationId === peer.id,
      ),
  );
  assert.equal(next.s.messages(peer.id).length, 0);
  assert.equal(next.s.all("approval").length, 0);
  await action(next, "main", "skill.disable", { id: skill.id });
  assert.equal(next.s.need(skill.id).enabled, false);
  await assert.rejects(
    next.skills.execute("main", skill.id, {}),
    /disabled/,
  );
});

test("each skill run executes in an isolated Node subprocess without host secrets or child_process", async (ctx) => {
  const { core } = fixture(ctx);
  const prevSecret = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = "sk-host-secret-must-not-leak";
  ctx.after(() => {
    if (prevSecret === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = prevSecret;
  });
  const skill = await core.skills.learn("main", {
    ...definition,
    program: `let count = 0; export function main(){count++;return [count, typeof fetch, process.env.OPENAI_API_KEY ?? null]}`,
    test: "export function main(){return true}",
  });
  for (const input of [1, 2])
    assert.deepEqual(
      await core.skills.run("main", skill.id, "program", input),
      [1, "function", null],
    );
  await assert.rejects(
    core.skills.learn("main", {
      title: "越权执行",
      description: "尝试派生子进程",
      program: `import { execSync } from "node:child_process"; export function main(){ return { status: "ok", data: execSync("echo hi") }; }`,
      test: `import { main as run } from "./program.mjs"; export function main(){ run(); return true; }`,
    }),
    /ERR_ACCESS_DENIED|restricted|自测未通过/i,
  );
});

test("editing skill source adds a version and rollback restores the previous version", async (ctx) => {
  const { core } = fixture(ctx);
  const original = {
    title: "换算",
    description: "旧程序",
    program: `export function main({value}){return {status:"ok",data:value*2}}`,
    test: "export function main(){return true}",
  };
  const skill = await core.skills.learn("main", original);
  assert.deepEqual(
    await core.skills.run("main", skill.id, "program", { value: 3 }),
    { status: "ok", data: 6 },
  );
  const current = core.s.need(skill.id);
  const edited = await action(core, "main", "skill.add", {
    id: skill.id,
    expectedRevision: current.revision,
    title: skill.title,
    skill: {
      ...original,
      program: `export function main({value}){return {status:"ok",data:value*10}}`,
    },
  });
  assert.equal(edited.id, skill.id);
  assert.equal(edited.activeVersion, 2);
  assert.equal(edited.versions.length, 2);
  assert.notEqual(edited.hash, skill.hash);
  assert.equal(edited.status, "provisional");
  assert.equal(edited.enabled, true);
  assert.deepEqual(
    await core.skills.run("main", skill.id, "program", { value: 3 }),
    { status: "ok", data: 30 },
  );
  await action(core, "main", "skill.rollback", {
    id: skill.id,
    version: 1,
  });
  assert.equal(core.s.need(skill.id).activeVersion, 1);
  assert.deepEqual(
    await core.skills.run("main", skill.id, "program", { value: 3 }),
    { status: "ok", data: 6 },
  );
});

test("review_first holds a new version until approval and keeps the active version", async (ctx) => {
  const { core } = fixture(ctx);
  const original = {
    title: "换算",
    description: "旧程序",
    program: `export function main({value}){return {status:"ok",data:value*2}}`,
    test: "export function main(){return true}",
  };
  const skill = await core.skills.learn("main", original);
  await action(core, "main", "config", {
    values: { "learning.mode": "review_first" },
  });
  const current = core.s.need(skill.id);
  const edited = await action(core, "main", "skill.add", {
    id: skill.id,
    expectedRevision: current.revision,
    title: skill.title,
    skill: {
      ...original,
      description: "新程序",
      program: `export function main({value}){return {status:"ok",data:value*10}}`,
    },
  });
  assert.equal(edited.pendingVersion, 2);
  assert.equal(edited.activeVersion, 1);
  assert.equal(edited.enabled, true);
  assert.deepEqual(
    await core.skills.execute("main", skill.id, { value: 3 }),
    { status: "ok", data: 6 },
  );
  const approved = await action(core, "main", "skill.approve", {
    id: skill.id,
  });
  assert.equal(approved.activeVersion, 2);
  assert.equal(approved.pendingVersion, null);
  assert.equal(approved.enabled, true);
  assert.deepEqual(
    await core.skills.execute("main", skill.id, { value: 3 }),
    { status: "ok", data: 30 },
  );
});
