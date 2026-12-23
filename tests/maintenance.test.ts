import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { existsSync, rmSync } from "node:fs";
import { fixture, idle, input } from "./fixture.ts";
import { installAssistant } from "./assistant.ts";
import { setup } from "./server.ts";
import type { Suo } from "../packages/core/index.ts";
import { digest } from "../packages/storage/index.ts";

function enable(core: Suo) {
  core.s.patch("preferences", { values: { ...core.s.prefs(), quiet: "" } });
}

async function send(ctx: TestContext, core: Suo, chat: string, text: string) {
  const receipt = core.submit(chat, input(text), "web");
  assert.equal(receipt.delivery, "running");
  await ctx.waitFor(() =>
    assert.equal(core.s.msg(receipt.messageId).status, "done"),
  );
  return receipt.messageId;
}

async function ready(ctx: TestContext, external = false) {
  const env = fixture(ctx);
  const { core } = env;
  enable(core);
  if (external) {
    core.runtime.adapters.reflector = [
      process.execPath,
      resolve("tests/acp.mjs"),
      "--review",
    ];
    core.tree.setAgent("memory_consolidation", "reflector", 0);
  }
  const peer = core.conversations.new({ title: "文档检查" }).id;
  await send(ctx, core, "main", "请检查构建结果");
  await send(ctx, core, peer, "请检查文档质量");
  const requests: string[][] = [];
  const held = Promise.withResolvers<string>();
  core.runtime.reflect = async ({ input }) => {
    requests.push(
      JSON.parse(input).turns.map((row: { request: string }) => row.request),
    );
    return held.promise;
  };
  await core.poll(Date.now() + 300_000);
  return { ...env, peer, requests, held };
}

test("direct reviews run independently and never occupy a foreground slot", async (ctx) => {
  const { core, requests, held, peer } = await ready(ctx);
  assert.deepEqual(requests, [["请检查构建结果"], ["请检查文档质量"]]);
  assert.equal(core.maintenance.status().tasks.length, 2);
  await send(ctx, core, peer, "将结果按章节列出");
  await core.poll(Date.now() + 300_000);
  assert.equal(requests.length, 2);
  held.resolve("{}");
  await idle(core);
  await core.poll(Date.now() + 300_000);
  await idle(core);
  assert.deepEqual(requests.at(-1), ["将结果按章节列出"]);
  assert.equal(core.maintenance.status().busy, false);
});

test("ACP yields only unstarted reviews for the source chat and coalesces their evidence", async (ctx) => {
  const { core, requests, held, peer } = await ready(ctx, true);
  const tasks = () =>
    core.maintenance
      .status()
      .tasks.map((task) => [task.conversationId, task.status]);
  assert.deepEqual(tasks(), [
    ["main", "running"],
    [peer, "queued"],
  ]);
  await send(ctx, core, peer, "也请检查术语一致性");
  assert.deepEqual(tasks(), [["main", "running"]]);
  assert.equal(core.s.all("learningReport", peer)[0].status, "cancelled");
  await core.poll(Date.now() + 300_000);
  assert.equal(requests.length, 1);
  held.resolve("{}");
  await idle(core);
  assert.deepEqual(requests, [
    ["请检查构建结果"],
    ["请检查文档质量", "也请检查术语一致性"],
  ]);
  assert.equal(core.s.all("learningReport", peer)[0].status, "completed");
  assert.equal(core.s.messages(peer).length, 4);
});

test("an isolated ACP process can wait while the same chat completes another foreground turn", async (ctx) => {
  const { core, home } = fixture(ctx);
  enable(core);
  const gate = resolve(home, "review-ready");
  core.runtime.adapters.reflector = [
    process.execPath,
    resolve("tests/acp.mjs"),
    "--review",
    "--review-gate",
    gate,
  ];
  core.tree.setAgent("memory_consolidation", "reflector", 0);
  await send(ctx, core, "main", "请整理今天的测试结果");
  await core.poll(Date.now() + 300_000);
  try {
    await ctx.waitFor(() => assert.ok(existsSync(gate)), { timeout: 15000 });
    await send(ctx, core, "main", "再单独列出失败的用例");
    assert.equal(core.s.messages("main").length, 4);
    assert.equal(core.s.all("learningReport")[0].status, "running");
    assert.equal(core.s.all("skill").length, 0);
  } finally {
    rmSync(gate, { force: true });
  }
  await idle(core);
  assert.equal(core.s.all("learningReport")[0].status, "completed");
  assert.equal(core.memory.owner("main")[0].title, "测试结果按状态分组");
  assert.equal(core.s.messages("main").length, 4);
});

test("a queued evolution yields to new chat activity and retains its evidence", async (ctx) => {
  const { core } = fixture(ctx);
  enable(core);
  core.runtime.adapters.reflector = [
    process.execPath,
    resolve("tests/acp.mjs"),
    "--review",
  ];
  core.tree.setAgent("memory_consolidation", "reflector", 0);
  core.tree.setAgent("tree_evolution", "reflector", 1);
  core.tree.setLimits({ turns: 2 }, 2);
  const peer = core.conversations.new({ title: "项目资料" }).id;
  await send(ctx, core, peer, "整理本周的项目工作");
  await send(ctx, core, peer, "请列出下周计划");
  core.runtime.reflect = async () => "{}";
  await core.poll(Date.now() + 300_000);
  await idle(core);
  await send(ctx, core, "main", "整理本周的工作");
  const held = Promise.withResolvers<string>();
  core.runtime.reflect = () => held.promise;
  try {
    await core.poll(Date.now() + 1_800_000);
    const queued = core.s.all("learningReport", peer)[0];
    assert.equal(queued.stage, "tree_evolution");
    assert.equal(queued.status, "queued");
    await send(ctx, core, peer, "下次汇报还要加上风险");
    assert.equal(core.s.need(queued.id).status, "cancelled");
  } finally {
    held.resolve("{}");
    await idle(core);
  }
  for (const delay of [300_000, 1_800_000]) {
    await core.poll(Date.now() + delay);
    await idle(core);
  }
  const result = core.s.all("learningReport", peer)[0];
  assert.equal(result.stage, "tree_evolution");
  assert.equal(result.sources.length, 3);
});

test("stopping the ACP lane discards queued work and ignores late completions", async (ctx) => {
  const { core, held, requests } = await ready(ctx, true);
  assert.equal(core.maintenance.stop(), 2);
  await idle(core);
  held.resolve(JSON.stringify({ memories: [{ title: "已停止的整理结果" }] }));
  await core.poll(Date.now() + 300_000);
  await idle(core);
  assert.equal(requests.length, 1);
  assert.deepEqual(
    core.s.all("learningReport").map((row) => row.status),
    ["cancelled", "cancelled"],
  );
  assert.equal(core.memory.owner().length, 0);
  assert.equal(core.s.all("inbox").length, 0);
});

test("review delay comes entirely from the tree and measures the last settled turn", async (ctx) => {
  const { core } = fixture(ctx);
  enable(core);
  core.tree.edit(
    "memory_consolidation",
    {
      op: "guard",
      when: { path: "learning.quietSeconds", op: "gte", value: 45 },
    },
    0,
  );
  await send(ctx, core, "main", "请列出完整的测试结果");
  const now = Date.now();
  await core.poll(now + 30000);
  assert.equal(core.s.all("learningReport").length, 0);
  await core.poll(now + 45000);
  await idle(core);
  assert.equal(core.s.all("learningReport")[0].status, "completed");
});

test("a failed review retries once with its original sources and never reports success", async (ctx) => {
  const { core } = fixture(ctx);
  enable(core);
  await send(ctx, core, "main", "检查本次修改的测试结果");
  core.runtime.reflect = async () => {
    throw new Error("offline");
  };
  const state = core.s.all("learningState")[0];
  core.s.patch(state.id, { settledAt: Date.now() - 300_000 });
  core.s.patch("main", { activity: Date.now() - 300_000 });
  for (const offset of [0, 1000, 61000, 122000]) {
    await core.poll(Date.now() + offset);
    await idle(core);
    if (offset === 1000) assert.equal(core.s.all("learningReport").length, 1);
  }
  const reports = core.s.all("learningReport");
  assert.deepEqual(
    reports.map((row) => row.status),
    ["failed", "failed"],
  );
  assert.deepEqual(reports[0].sources, reports[1].sources);
  assert.equal(core.s.all("inbox").length, 0);
});

test("upgrading preserves accumulated experience without reviewing completed sources again", async (ctx) => {
  const { core, restart } = fixture(ctx);
  enable(core);
  core.tree.setLimits({ turns: 2 }, 0);
  await send(ctx, core, "main", "请检查第一份文档");
  await core.poll(Date.now() + 300_000);
  await idle(core);
  await send(ctx, core, "main", "请检查第二份文档");
  const project = core.s.need("main").projectId;
  const runs = core.s
    .all("run", "main")
    .reverse()
    .map((row) => row.id);
  const id = "learning_" + digest(["main", project, "all"]);
  core.s.del(id);
  core.s.put(
    "learningState",
    {
      conversationId: "main",
      project,
      scope: "all",
      runs,
      reviewPending: true,
      status: "pending",
    },
    id,
  );
  const next = await restart();
  await next.poll(Date.now() + 300_000);
  await idle(next);
  assert.deepEqual(next.s.all("learningReport")[0].sources, [runs[1]]);
  await next.poll(Date.now() + 1_800_000);
  await idle(next);
  const dream = next.s.all("learningReport")[0];
  assert.equal(dream.stage, "tree_evolution");
  assert.deepEqual(dream.sources, runs);
});

test("an unrelated foreground turn keeps consolidation idle while another chat can review", async (ctx) => {
  const { core } = fixture(ctx);
  enable(core);
  core.tree.setLimits({ turns: 1 }, 0);
  const peer = core.conversations.new({ title: "另一个聊天" });
  await send(ctx, core, peer.id, "请检查这份文档的格式");
  const wait = Promise.withResolvers<string>();
  core.runtime.run = () => wait.promise;
  const receipt = core.submit("main", input("请汇总本周工作"), "web");
  try {
    await ctx.waitFor(() =>
      assert.equal(core.s.msg(receipt.messageId).status, "running"),
    );
    await core.poll(Date.now() + 1_800_000);
    await ctx.waitFor(() =>
      assert.equal(
        core.s.all("learningReport", peer.id)[0]?.status,
        "completed",
      ),
    );
    await core.poll(Date.now() + 1_800_000);
    assert.equal(core.s.all("learningReport").length, 1);
  } finally {
    wait.resolve("本周工作已汇总");
    await idle(core);
  }
});

test("a skill edited during consolidation keeps the owner's version", async (ctx) => {
  const { core } = fixture(ctx);
  enable(core);
  core.tree.setLimits({ turns: 2 }, 0);
  core.tree.toggle("memory_consolidation", false, 1);
  const title = "按项目汇总周报";
  const skill = await core.skills.learn("main", {
    title,
    description: "列出进展",
  });
  await send(ctx, core, "main", "请汇总本周的项目进展");
  await send(ctx, core, "main", "再列出各项目风险");
  const held = Promise.withResolvers<string>();
  core.runtime.reflect = () => held.promise;
  await core.poll(Date.now() + 1_800_000);
  await core.skills.learn(
    "main",
    { title, description: "仅列出已交付的成果" },
    skill.id,
  );
  held.resolve(
    JSON.stringify({
      skills: [{ id: skill.id, title, description: "把风险列在开头" }],
    }),
  );
  await idle(core);
  assert.equal(core.s.need(skill.id).description, "仅列出已交付的成果");
  assert.equal(core.s.all("inbox").length, 0);
});

test("consolidation consumes only its own batch and preserves pending reviews and later turns", async (ctx) => {
  const { core } = fixture(ctx);
  enable(core);
  core.tree.setLimits({ turns: 2 }, 0);
  core.tree.toggle("memory_consolidation", false, 1);
  await send(ctx, core, "main", "请检查第一份报告");
  await send(ctx, core, "main", "请检查第二份报告");
  const held = Promise.withResolvers<string>();
  core.runtime.reflect = () => held.promise;
  await core.poll(Date.now() + 1_800_000);
  const third = await send(ctx, core, "main", "请检查第三份报告");
  held.resolve("{}");
  await idle(core);
  assert.equal(core.s.all("learningReport")[0].sources.length, 2);
  core.tree.toggle("memory_consolidation", true, 2);
  await core.poll(Date.now() + 1_800_000);
  await idle(core);
  const review = core.s.all("learningReport")[0];
  assert.equal(review.stage, "memory_consolidation");
  assert.equal(review.sources.length, 3);
  await send(ctx, core, "main", "请检查第四份报告");
  for (const step of [1, 2]) {
    await core.poll(Date.now() + 1_800_000 + step);
    await idle(core);
  }
  const dream = core.s.all("learningReport")[0];
  assert.equal(dream.stage, "tree_evolution");
  assert.deepEqual(
    dream.sources,
    review.sources.slice(2).concat(core.s.all("learningReport")[1].sources),
  );
  assert.equal(core.s.need(dream.sources[0]).messageId, third);
});

test("restart restores interrupted work and leaves completed batches consumed", async (ctx) => {
  const { restart, held } = await ready(ctx, true);
  const core = await restart();
  held.resolve("{}");
  core.runtime.adapters.reflector = [
    process.execPath,
    resolve("tests/acp.mjs"),
    "--review",
  ];
  core.runtime.reflect = async () => "{}";
  await core.poll(Date.now() + 300_000);
  await idle(core);
  await core.poll(Date.now() + 300_000);
  await idle(core);
  const reports = core.s.byStatus("learningReport", "completed");
  assert.equal(reports.length, 2);
  assert.equal(new Set(reports.flatMap((row) => row.sources)).size, 2);
});

test("owner can inspect and stop one background task without stopping the service", async (ctx) => {
  const { core, url } = await setup(ctx);
  installAssistant(core);
  enable(core);
  const held = Promise.withResolvers<string>();
  core.runtime.reflect = () => held.promise;
  await send(ctx, core, "main", "检查今天所有的报告");
  await core.poll(Date.now() + 300_000);
  const headers = { "X-Suo": "1", "Content-Type": "application/json" };
  const response = await fetch(`${url}/maintenance`, { headers });
  assert.equal(response.status, 200);
  const { tasks } = await response.json();
  assert.equal(tasks[0].status, "running");
  const stopped = await fetch(`${url}/maintenance/stop`, {
    method: "POST",
    headers,
    body: JSON.stringify({ id: tasks[0].id }),
  });
  assert.deepEqual(await stopped.json(), { stopped: 1 });
  held.resolve("{}");
  await idle(core);
  assert.equal(core.s.need(tasks[0].id).status, "cancelled");
  await send(ctx, core, "main", "核对最终检查结论");
});
