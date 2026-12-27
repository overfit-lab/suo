import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { action } from "../packages/core/commands.ts";
import type { Suo } from "../packages/core/index.ts";
import { thresholds } from "../packages/contracts/learning.ts";
import { fixture, idle, input } from "./fixture.ts";
import { backend, reply, type Payload } from "./chatStream.ts";

function setup(ctx: TestContext) {
  const env = fixture(ctx);
  const { core } = env;
  core.s.patch("preferences", { values: { ...core.s.prefs(), quiet: "" } });
  core.tree.setLimits({ reviewTurns: 1 }, 0);
  return env;
}
async function turn(core: Suo, text: string, chat = "main") {
  const { messageId } = core.conversations.send(chat, input(text));
  await core.turn(core.s.msg(messageId));
  assert.equal(core.s.msg(messageId).status, "done");
  return messageId;
}
async function tick(core: Suo, delay = 300_000) {
  await core.poll(Date.now() + delay);
  await idle(core);
}
const draft = {
  title: "查看构建情况",
  description: "查看构建是否已经完成",
  program: `export function main(){return {status:"ok",data:{ready:true}}}`,
  test: `import {main as run} from './program.mjs'; export function main(){return run().data.ready}`,
  check: `export function main({result}){return result.data.ready}`,
};

test("after restart memory consolidation only proposes memories and later evolution self-tests skills", async (t) => {
  const env = setup(t);
  env.core.tree.setLimits({ reviewTurns: 1, turns: 2 }, 1);
  await turn(env.core, "请检查项目构建状态");
  const id = await turn(env.core, "修复构建失败后保留可复用的检查步骤");
  const core = await env.restart();
  const existing = core.s.messages("main");
  core.runtime.reflect = async (req) => {
    assert.match(req.input, /构建失败/);
    return JSON.stringify({
      memories: [{ content: "构建结果按平台分组" }],
      skills: [draft, draft, { title: "不完整" }],
    });
  };
  await tick(core);
  const reports = core.s.all("learningReport");
  assert.equal(reports.length, 1);
  assert.equal(reports[0].status, "completed");
  assert.equal(reports[0].result.rejected, 0);
  assert.equal(reports[0].messageId, id);
  assert.equal(core.s.all("skill").length, 0);
  assert.equal(core.memory.owner("main")[0].status, "proposed");
  assert.equal(core.memory.owner("main")[0].source, id);
  assert.deepEqual(core.s.messages("main"), existing);
  await tick(core);
  assert.equal(core.s.all("learningReport").length, 1);
  await tick(core, 1_800_000);
  const [evolution] = core.s.all("learningReport");
  assert.equal(evolution.stage, "tree_evolution");
  assert.equal(evolution.result.rejected, 1);
  const [skill] = core.s.all("skill");
  assert.equal(skill.source, evolution.id);
  assert.equal(skill.status, "provisional");
  assert.equal(skill.enabled, true);
  assert.equal(skill.tested?.ok, true);
});

test("review requests use a fresh tool-free provider call, respect quota, and cannot accept model-issued actions", async (t) => {
  const { core } = setup(t);
  core.runtime.setKey("opencode-go", "fixture");
  core.s.patch("main", { backend });
  await action(core, "main", "config", { values: { dailyAutonomous: "1" } });
  const calls: Payload[] = [];
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
  });
  globalThis.fetch = async (url, init) => {
    const body = (await new Request(url, init).json()) as Payload;
    calls.push(body);
    return reply(
      body.tools?.length
        ? "已完成核验。"
        : JSON.stringify({
            skills: [{ title: "快速筛选", description: "先筛选失败项目" }],
            rules: [{ title: "越权", root: { type: "agent" } }],
          }),
    );
  };
  await turn(core, "按上次方式检查结果");
  await tick(core);
  assert.equal(calls.length, 2);
  assert.ok(!calls[1].tools?.length);
  assert.equal(core.s.all("skill").length, 0);
  assert.equal(core.s.all("rule").length, 0);
  const usage = core.s.usage.all().find((u) => u.lane === "autonomous")!;
  assert.equal(usage.requests, 1);
  assert.ok(usage.output > 0);
  await turn(core, "再执行一轮检查并整理结果");
  await tick(core);
  assert.equal(calls.length, 3);
});

test("memory consolidation counts distinct modified memories, archives exact duplicates by scope and keeps referenced facts", async (t) => {
  const { core } = setup(t);
  const memory = (key: string, content: string, scope = "conversation") =>
    core.memory.add("main", { key, content, scope });
  const first = memory("第一条", "周报每周五提交");
  for (let i = 0; i < 6; i++)
    core.memory.change("main", "update", { id: first.id, content: first.content });
  await tick(core);
  assert.equal(core.s.all("learningReport").length, 0);
  const linked = memory("链接", "周报每周五提交");
  core.tree.save("main", "按需读取", {
    phase: "context",
    on: "message",
    root: { type: "inject", memory: [linked.id] },
  });
  const personal = memory("个人", "周报每周五提交", "private");
  memory("第二条", "周报每周五提交");
  memory("第三条", "汇总进度");
  await tick(core);
  const reports = core.s.all("learningReport");
  assert.equal(reports[0].stage, "memory_consolidation");
  assert.equal(core.memory.get("main", linked.id).status, "confirmed");
  assert.equal(core.memory.get("main", personal.id).status, "confirmed");
  assert.equal(
    core.memory.owner("main").filter((m) => m.status === "archived").length,
    1,
  );
  await tick(core);
  assert.equal(core.s.all("learningReport").length, 1);
});

test("memory pressure wakes consolidation once. Review-first preserves every original", async (t) => {
  const { core } = setup(t);
  await action(core, "main", "config", {
    values: { "learning.mode": "review_first" },
  });
  for (const key of ["甲", "乙"])
    core.memory.add("main", { key, content: "记".repeat(1600) });
  await tick(core);
  assert.equal(core.s.all("learningReport")[0].result.duplicates.length, 1);
  assert.equal(
    core.memory.owner("main").filter((m) => m.status === "confirmed").length,
    2,
  );
  await tick(core);
  assert.equal(core.s.all("learningReport").length, 1);
});

test("verified independent invocations become a narrow rule and manual removal survives later consolidation", async (t) => {
  const { core } = setup(t);
  const skill = await core.skills.learn("main", draft);
  core.tree.setLimits(thresholds.parse({ reviewTurns: 1, turns: 1 }), 1);
  core.tree.toggle("memory_consolidation", false, 2);
  let requests = 0;
  const runSkill: typeof core.runtime.run = async (req) => {
    requests++;
    await req.tools.skill_run.call({ id: skill.id, input: {} });
    return "已检查";
  };
  core.runtime.run = runSkill;
  const t1 = Date.now() + 1_800_000;
  await turn(core, draft.title);
  await core.poll(t1);
  await idle(core);
  assert.equal(core.s.all("rule").length, 0);
  await turn(core, draft.title);
  const t2 = t1 + 45_000_000;
  await core.poll(t2);
  await idle(core);
  const [rule] = core.s.all("rule");
  assert.ok(rule?.enabled);
  assert.ok(
    rule.spec.root.children.some(
      (c: any) => c.path === "conversation.id" && c.value === "main",
    ),
  );
  await turn(core, draft.title);
  assert.equal(requests, 2);
  await turn(core, draft.title + "并发给我");
  assert.equal(requests, 3);
  await action(core, "main", "skill.disable", { id: skill.id });
  core.runtime.run = async () => {
    requests++;
    return "技能已停用，交由助手检查";
  };
  await turn(core, draft.title);
  assert.equal(requests, 4);
  await action(core, "main", "skill.enable", { id: skill.id });
  core.tree.remove("main", rule.id, core.s.need(rule.id).revision, true);
  core.runtime.run = runSkill;
  for (let i = 0; i < 2; i++) await turn(core, draft.title);
  await core.poll(t2 + 45_000_000);
  await idle(core);
  assert.equal(core.s.all("rule").length, 0);
});

test("review respects shared, plan, frozen, suppressed history and cancellation while active, and allows silent quiet-hour learning", async (t) => {
  const { core } = setup(t);
  const send = () => turn(core, "请帮我处理这个任务");
  const config = (values: Record<string, string>) =>
    action(core, "main", "config", { values });
  core.s.patch("main", { visibility: "shared" });
  await send();
  core.s.patch("main", { visibility: "private", permission: "plan" });
  await send();
  core.s.patch("main", { permission: "auto" });
  await config({ "learning.mode": "frozen" });
  await send();
  await config({ "learning.mode": "on" });
  const forgotten = await send();
  core.s.updateMessage(forgotten, "done", { suppressed: true });
  await tick(core);
  assert.equal(core.s.all("learningReport").length, 0);
  await config({ quiet: "00:00-23:59", timezone: "UTC" });
  await send();
  const pending = Promise.withResolvers<string>();
  core.runtime.reflect = () => pending.promise;
  await core.poll(Date.now() + 300_000);
  assert.equal(core.s.all("learningReport")[0].status, "running");
  await config({ "learning.mode": "off" });
  pending.resolve(JSON.stringify({ memories: [{ content: "构建报告按平台分组" }] }));
  await idle(core);
  assert.equal(core.s.all("learningReport")[0].status, "cancelled");
  assert.equal(core.s.all("skill").length, 0);
});

test("an ACP review uses its own read-only session without a bridge or chat output", async (t) => {
  const { resolve } = await import("node:path");
  const { core } = setup(t);
  core.runtime.adapters.reflector = [
    process.execPath,
    resolve("tests/acp.mjs"),
    "--review",
  ];
  core.runtime.url = "http://127.0.0.1:1";
  core.tree.setAgent("memory_consolidation", "reflector", 1);
  await turn(core, "汇总测试结果并检查失败用例");
  await core.poll(Date.now() + 300_000);
  await t.waitFor(
    () => assert.notEqual(core.s.all("learningReport")[0].status, "running"),
    { timeout: 15000 },
  );
  assert.equal(core.s.all("learningReport")[0].status, "completed");
  assert.equal(core.memory.owner("main")[0].content, "测试结果按状态分组");
  assert.equal(core.s.messages("main").length, 2);
  assert.equal(core.s.all("approval").length, 0);
});

test("a changed threshold wakes waiting work, merging only untouched duplicate proposals and keeping rule and memory protections", async (t) => {
  const { core } = setup(t);
  core.tree.toggle("memory_consolidation", false, 1);
  const duplicate = { title: "统一周报", description: "按项目整理周报" };
  core.runtime.run = async (req) => {
    await req.tools.skill_learn.call(duplicate);
    return "已整理";
  };
  for (let i = 0; i < 2; i++) await turn(core, "把项目周报合并一下");
  await tick(core, 1_800_000);
  assert.equal(core.s.all("skill").length, 1);
  assert.equal(core.s.all("skill")[0].versions.length, 2);
  const fact = core.memory.add("main", {
    content: "简报先列任务完成度",
    scope: "scoped",
  });
  const id = core.tree.save("main", "简报", {
    on: "message",
    phase: "context",
    root: { type: "inject", memory: [fact.id] },
  }).id;
  const agent = core.tree.save(
    "main",
    "同样的简报",
    {
      on: "message",
      phase: "context",
      root: { type: "inject", memory: [fact.id] },
    },
    undefined,
    undefined,
    false,
  );
  core.tree.setLimits(thresholds.parse({ reviewTurns: 1, turns: 2 }), 2);
  core.runtime.reflect = async () => "invalid response";
  await tick(core, 1_800_000);
  const report = core.s.all("learningReport")[0];
  assert.equal(report.stage, "tree_evolution");
  assert.equal(core.s.all("skill").length, 1);
  assert.ok(core.s.need(id).enabled);
  assert.equal(core.s.need(agent.id).enabled, false);
  assert.equal(core.memory.get("main", fact.id).status, "confirmed");
});

test("review reuses confirmed facts in scoped rules, respects review-first and declines restricted skill proposals", async (t) => {
  const { core } = setup(t);
  await action(core, "main", "config", {
    values: { "learning.mode": "review_first" },
  });
  const fact = core.memory.add("main", {
    key: "周报时间",
    content: "每周三提交",
    scope: "scoped",
  });
  core.tree.save("main", "技能需确认", {
    on: "skill_learn",
    phase: "before_action",
    root: { type: "ask" },
  });
  core.runtime.reflect = async (req) => {
    assert.match(req.input, /周报时间/);
    assert.doesNotMatch(req.input, /每周三提交/);
    return JSON.stringify({
      skills: [draft],
      rules: [{ title: "周报时间", keyword: "周报", memoryId: fact.id }],
    });
  };
  core.tree.toggle("memory_consolidation", false, 1);
  core.tree.setLimits({ reviewTurns: 1, turns: 2 }, 2);
  await turn(core, "周报应该如何提交");
  await turn(core, "下周周报的时间是什么");
  await tick(core, 1_800_000);
  assert.equal(core.s.all("skill").length, 0);
  assert.equal(core.s.all("approval").length, 0);
  const rule = core.s.all("rule").find((r) => r.title === "周报时间")!;
  assert.equal(rule.enabled, false);
  await action(core, "main", "rule.enable", { id: rule.id });
  const matching = core.tree.evaluate("context", "message", "main", {
    event: { text: "周报" },
  });
  assert.deepEqual(matching[0].result.plan[0].memory, [fact.id]);
  assert.deepEqual(
    core.tree.evaluate("context", "message", "main", {
      event: { text: "晚饭" },
    }),
    [],
  );
});

test("a running review keeps its snapshot while foreground messages form a new batch", async (t) => {
  const { core } = setup(t);
  await turn(core, "从源文件检查具体内容");
  const wait = Promise.withResolvers<string>();
  const batches: string[][] = [];
  core.runtime.reflect = async (request) => {
    batches.push(
      JSON.parse(request.input).turns.map(
        (row: { request: string }) => row.request,
      ),
    );
    return batches.length === 1 ? wait.promise : "{}";
  };
  try {
    await core.poll(Date.now() + 300_000);
    for (const text of ["更新一下刚才的要求", "再补充一项新的要求"]) {
      const receipt = core.submit("main", input(text), "web");
      assert.equal(receipt.delivery, "running");
      await t.waitFor(() =>
        assert.equal(core.s.msg(receipt.messageId).status, "done"),
      );
      await core.poll(Date.now() + 300_000);
      assert.equal(core.s.all("learningReport").length, 1);
      assert.equal(core.s.all("learningReport")[0].status, "running");
    }
  } finally {
    wait.resolve(JSON.stringify({ memories: [{ content: "构建报告按平台分组" }] }));
  }
  await idle(core);
  const first = core.s.all("learningReport")[0];
  assert.equal(first.status, "completed");
  assert.equal(first.sources.length, 1);
  assert.equal(core.s.all("inbox").length, 1);
  await tick(core);
  await tick(core);
  assert.deepEqual(batches, [
    ["从源文件检查具体内容"],
    ["更新一下刚才的要求", "再补充一项新的要求"],
  ]);
  assert.equal(core.s.all("learningReport")[0].sources.length, 2);
});

test("evolution aggregates cross-conversation turns and proposes pending versions without changing active ones", async (t) => {
  const { core } = setup(t);
  core.tree.toggle("memory_consolidation", false, 1);
  const peer = core.conversations.new({ title: "另一个聊天" });
  const skill = await core.skills.learn("main", {
    title: "每周汇报",
    description: "列出本周进展",
  });
  const other = await core.skills.learn(peer.id, {
    title: "文档检查",
    description: "检查文档格式",
  });
  await turn(core, "仅在另一个聊天出现的要求", peer.id);
  for (let i = 1; i <= 10; i++) await turn(core, `汇报本周进展第${i}次`);
  await tick(core, 1_800_000);
  assert.equal(core.s.all("learningReport").length, 0);
  await action(core, "main", "config", {
    values: { "learning.mode": "review_first" },
  });
  let evidence = "";
  core.runtime.reflect = async (req) => {
    evidence = req.input;
    return JSON.stringify({
      skills: [
        {
          id: skill.id,
          title: skill.title,
          description: "列出本周进展和风险",
        },
        {
          id: other.id,
          title: other.title,
          description: "调整其他聊天创建的技能",
        },
      ],
    });
  };
  await turn(core, "每周汇报也要列出风险");
  await tick(core, 1_800_000);
  assert.match(evidence, /另一个聊天出现/);
  assert.match(evidence, /每周汇报也要列出风险/);
  const [report] = core.s.all("learningReport");
  assert.equal(report.stage, "tree_evolution");
  assert.equal(report.result.rejected, 0);
  assert.equal(core.s.all("skill").length, 2);
  for (const id of [skill.id, other.id]) {
    const updated = core.s.need(id);
    assert.equal(updated.activeVersion, 1);
    assert.equal(updated.pendingVersion, 2);
    assert.equal(updated.enabled, true);
  }
});

test("read receipts and metadata updates preserve one review and one notification", async (t) => {
  const { core } = setup(t);
  await turn(core, "从源文件检查具体内容");
  const hold = Promise.withResolvers<string>();
  core.runtime.reflect = async () => hold.promise;
  await core.poll(Date.now() + 300_000);
  assert.equal(core.s.all("learningReport").length, 1);
  assert.equal(core.s.all("learningReport")[0].status, "running");
  core.s.patch("main", { read: core.s.need("main").lastSeq });
  core.s.patch("main", { title: "更改标题", pinned: true });
  await core.poll(Date.now() + 300_000);
  assert.equal(core.s.all("learningReport").length, 1);
  hold.resolve(JSON.stringify({ memories: [{ content: "构建报告按平台分组" }] }));
  await idle(core);
  const first = core.s.all("learningReport")[0];
  assert.equal(first.status, "completed");
  assert.equal(first.sources.length, 1);
  assert.equal(core.s.all("inbox").filter((i) => i.ref === first.id).length, 1);
  await core.poll(Date.now() + 300_000);
  assert.equal(core.s.all("learningReport").length, 1);
  assert.equal(core.s.all("inbox").length, 1);
});

test("a suppressed source invalidates a snapshot before applying suggestions", async (t) => {
  const { core } = setup(t);
  const id = await turn(core, "复盘前撤回这条消息");
  const hold = Promise.withResolvers<string>();
  core.runtime.reflect = () => hold.promise;
  await core.poll(Date.now() + 300_000);
  core.s.updateMessage(id, "done", { suppressed: true });
  hold.resolve(JSON.stringify({ memories: [{ content: "构建报告按平台分组" }] }));
  await idle(core);
  await tick(core);
  assert.deepEqual(
    core.s.all("learningReport").map((row) => row.status),
    ["cancelled"],
  );
  assert.equal(core.s.all("skill").length, 0);
});

test("a quiet review preserves an existing program when the model returns rewritten instructions", async (t) => {
  const { core } = setup(t);
  const skill = await core.skills.learn("main", draft);
  await turn(core, "再次查看构建情况并核对输出");
  core.runtime.reflect = async () =>
    JSON.stringify({
      skills: [
        { id: skill.id, title: skill.title, description: "重新检查构建结果" },
      ],
    });
  await tick(core);
  assert.equal(core.s.need(skill.id).activeVersion, 1);
  assert.equal(core.s.need(skill.id).kindName, "program");
  assert.equal(core.s.all("inbox").length, 0);
});
