import { test } from "node:test";
import assert from "node:assert/strict";
import { action } from "../packages/core/commands.ts";
import { Budget } from "../packages/autonomy/budget.ts";
import { replay } from "../packages/behavior/replay.ts";
import { uid } from "../packages/storage/index.ts";
import { fixture, input } from "./fixture.ts";

const usage = {
  input: 33502,
  output: 3767,
  cacheRead: 176768,
  cacheWrite: 0,
  cost: { total: 0.007815804 },
};

test("only a chosen quota stops the next request, and clearing it allows the same conversation to continue", async (ctx) => {
  const { core } = fixture(ctx);
  const configure = (values: Record<string, string>) =>
    action(core, "main", "config", { values });
  const turn = new Budget(core.s, uid(), "main", "interactive");
  turn.request();
  turn.record(usage);
  turn.request();
  await configure({ tokens: "37270" });
  turn.request();
  turn.record({ ...usage, input: 0, output: 0, cacheWrite: 1 });
  assert.throws(() => turn.request(), /每轮词元上限.*37270/);
  await configure({ tokens: "", cost: "0.01" });
  assert.throws(() => turn.request(), /每轮费用上限.*0.01/);
  await configure({ tokens: "0", cost: "0" });
  turn.request();
  assert.equal(core.s.all("usage")[0].requests, 4);
  for (const values of [
    { tokens: "-1" },
    { tokens: "1.5" },
    { dailyAutonomous: "xyz" },
    { cost: "-0.1" },
  ]) {
    await assert.rejects(action(core, "main", "config", { values }));
  }
});

test("background work and follow-ups have independent optional daily quotas, and manual messages remain available", async (ctx) => {
  const { core } = fixture(ctx);
  const start = (lane: "interactive" | "autonomous" | "background") =>
    new Budget(core.s, uid(), "main", lane);
  for (const lane of ["autonomous", "background"] as const) {
    for (let i = 0; i < 50; i++) start(lane);
  }
  await action(core, "main", "config", {
    values: { dailyAutonomous: "50", dailyBackground: "51" },
  });
  assert.throws(() => start("autonomous"), /自动唤醒次数/);
  start("background");
  assert.throws(() => start("background"), /后台任务次数/);
  start("interactive").request();
  await action(core, "main", "config", {
    values: { dailyAutonomous: "", dailyBackground: "" },
  });
  start("autonomous");
  start("background");
});

test("rules checking available follow-ups agree with replay even when the user has set no quota", async (ctx) => {
  const { core } = fixture(ctx);
  const spec = {
    on: "article.saved",
    root: {
      type: "sequence",
      children: [
        { type: "condition", path: "remaining", op: "gt", value: 0 },
        { type: "nothing" },
      ],
    },
  };
  core.tree.save("main", "跟进", spec);
  assert.equal(await core.fire("main", { kind: spec.on }), 1);
  assert.equal(replay(core.s, "main", spec).matched, 1);
});

test("elapsed wall time alone does not cancel a conversation or a delegated task", async (ctx) => {
  const { core } = fixture(ctx);
  ctx.mock.timers.enable({ apis: ["setTimeout"] });
  const run = core.runtime.run.bind(core.runtime);
  core.runtime.run = async (request) => {
    ctx.mock.timers.tick(20 * 60 * 1000);
    request.signal.throwIfAborted();
    return run(request);
  };
  const { messageId } = core.conversations.send("main", input("处理大项目"));
  await core.turn(core.s.msg(messageId));
  assert.equal(core.s.messages("main").at(-1)?.text, "处理大项目");
  const task = core.task("main", "汇总", { auto: true });
  await core.background(task);
  assert.equal(core.s.need(task.id).status, "completed");
});
