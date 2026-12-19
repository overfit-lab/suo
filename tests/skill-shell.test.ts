import { test } from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./fixture.ts";
import { action } from "../packages/core/commands.ts";
import { uid } from "../packages/storage/index.ts";

const definition = {
  title: "命令回执",
  description: "读取命令运行结果",
  permissions: ["shell"],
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
  await assert.rejects(core.skills.test(skill.id), /授权/);
  assert.equal(core.s.all("operation").length, 0);
  await assert.rejects(
    action(core, "main", "skill.shell", { ...grant, hash: "wrong" }),
  );
  await assert.rejects(
    action(core, core.chats.new({}).id, "skill.shell", grant),
  );
  await action(core, "main", "skill.shell", grant);
  const tested = await core.skills.test(skill.id);
  assert.equal(tested.tested.ok, true, tested.tested.reason);
  const proof = await action(core, "main", "skill.verify", {
    id: skill.id,
    input: {},
  });
  await action(core, "main", "skill.confirm", {
    id: skill.id,
    run: proof.run,
    passed: true,
  });
  const revision = core.skills.learn("main", definition, skill.id);
  await assert.rejects(core.skills.run(revision.id, "program", {}), /授权/);
  core.tree.save("main", "自动处理", {
    on: "schedule.due",
    root: { type: "skill", skillId: skill.id, version: skill.version },
  });
  const next = await restart();
  next.runtime.run = async () => assert.fail("unexpected model call");
  await next.fire("main", { kind: "schedule.due", id: uid(), title: "执行" });
  assert.ok(
    next.s
      .messages("main")
      .some((message) => message.text.includes("command-result")),
  );
  assert.equal(next.s.all("approval").length, 0);
  await action(next, "main", "skill.shell", { ...grant, revoke: true });
  assert.equal(next.s.need(skill.id).enabled, false);
  await assert.rejects(next.skills.run(skill.id, "program", {}), /授权/);
});
test("calculation skills have isolated state and no host process or tools", async (ctx) => {
  const { core } = fixture(ctx);
  const skill = core.skills.learn("main", {
    ...definition,
    permissions: [],
    program: `export function main(){state.count=(state.count||0)+1;return [state.count,typeof process,typeof fetch,Object.keys(tools)]}`,
  });
  for (const input of [1, 2])
    assert.deepEqual(await core.skills.run(skill.id, "program", input), [
      1,
      "undefined",
      "undefined",
      [],
    ]);
  await assert.rejects(
    action(core, "main", "skill.shell", {
      id: skill.id,
      hash: skill.hash,
      confirmed: true,
    }),
  );
});
test("revoking Shell cancels an active command", async (ctx) => {
  const { core } = fixture(ctx);
  const skill = core.skills.learn("main", {
    ...definition,
    program: `export async function main(){return await tools.bash({command:"sleep 12"})}`,
  });
  const grant = { id: skill.id, hash: skill.hash, confirmed: true };
  await action(core, "main", "skill.shell", grant);
  const started = Promise.withResolvers<void>();
  core.s.events.on("event", (row) => {
    if (core.s.get(row.ref)?.title === "bash") started.resolve();
  });
  const running = core.skills.run(skill.id, "program", {});
  await started.promise;
  await new Promise((resolve) => setTimeout(resolve, 60));
  await action(core, "main", "skill.shell", { ...grant, revoke: true });
  await assert.rejects(running);
});
