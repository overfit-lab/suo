import { authorizeSkill } from "./fixture.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { personalSkill } from "./personalSkill.ts";
import { setTimeout as sleep } from "node:timers/promises";
import { action, slash } from "../packages/core/commands.ts";
import { uid } from "../packages/storage/index.ts";
import { tick } from "../packages/behavior/index.ts";
import { registry } from "./tools.ts";
import { runProgram } from "../packages/skills/program.ts";
import { fixture, idle, input } from "./fixture.ts";
test("explicit cross-chat references are live until source deletion", async (ctx) => {
  const { core } = fixture(ctx);
  const from = core.conversations.new({ title: "来源" });
  const msg = core.s.add(from.id, "assistant", "结论一");
  const row = await action(core, from.id, "conversation.reference", {
    id: "main",
    messageId: msg.id,
  });
  assert.equal(core.conversations.reference(row)?.text, "结论一");
  core.conversations.remove(from.id);
  assert.equal(core.conversations.reference(row), null);
  assert.throws(() => core.conversations.send(from.id, input("未知目标")));
});
test("fixture A to B to independent C and back preserves both decisions and artifacts", async (ctx) => {
  const { core } = fixture(ctx);
  for (const text of [
    "项目 A 的后端就用 TypeScript。数据库下次再定。",
    "今天说项目 B，它的原型先做移动端。",
  ]) {
    core.conversations.send("main", input(text));
    await idle(core);
  }
  const attachmentIds = ["a", "b", "c"].map(
    (name) =>
      core.conversations.file(
        "main",
        name + ".csv",
        Buffer.from("name,price\n" + name + ",42\n"),
      ).id,
  );
  core.conversations.send("main", {
    ...input("插个事，帮我把这三份报价整理成表，叫 C。"),
    attachmentIds,
  });
  await idle(core);
  const task = core.s.all("task")[0];
  assert.equal(task.status, "completed");
});
test("stopping one running conversation does not cancel a parallel reply or a queued input", async (ctx) => {
  const { core } = fixture(ctx);
  const other = core.conversations.new({});
  core.runtime.run = async (req) => {
    if (req.input === "慢") await sleep(1500, null, { signal: req.signal });
    return "完成 " + req.input;
  };
  core.conversations.send("main", input("慢"));
  core.conversations.send("main", { ...input("排队"), mode: "queue" });
  core.conversations.send(other.id, input("并行"));
  core.drain();
  await action(core, "main", "stop", {});
  await idle(core);
  assert.equal(core.s.messages("main")[0].status, "cancelled");
  assert.equal(core.s.messages("main").at(-1)?.text, "完成 排队");
  assert.equal(core.s.messages(other.id).at(-1)?.text, "完成 并行");
});
test("Web and CLI keep ordered replies and durable request IDs", async (ctx) => {
  const { core, restart } = fixture(ctx);
  const body = input("待办 发布");
  const ack = core.conversations.send("main", body);
  core.conversations.send("main", input("记住 蓝色"), "cli");
  await idle(core);
  const next = await restart();
  assert.deepEqual(next.conversations.send("main", body), ack);
  assert.throws(() => next.conversations.send("main", { ...body, text: "另一个任务" }));
  const rows = next.s.messages("main");
  assert.deepEqual(
    rows.map((row) => row.seq),
    [1, 2, 3, 4],
  );
  assert.equal(rows[1].source, "cli");
  assert.equal(rows[2].meta.replyTo, rows[0].id);
  assert.equal(rows[3].meta.replyTo, rows[1].id);
  assert.equal(next.s.all("task").length, 1);
});
test("forks have a fixed cutoff and main chat cannot be removed", async (ctx) => {
  const { core, restart } = fixture(ctx);
  for (const text of [
    "项目A，决定周四交付",
    "项目B，决定周五交付",
    "待办 补文档",
  ]) {
    core.conversations.send("main", input(text));
    await idle(core);
  }
  const next = await restart();
  const last = next.s.messages("main").at(-1)!;
  const cutoff = 2;
  const branch = next.conversations.new({
    forkFrom: { conversationId: "main", throughSeq: cutoff },
  });
  assert.equal(next.conversations.seed(branch.id)?.throughSeq, cutoff);
  assert.equal(next.conversations.seed(branch.id)?.sourceConversationId, "main");
  assert.equal(next.s.messages(branch.id).length, 0);
  assert.throws(() =>
    next.conversations.send(branch.id, { ...input("继续"), replyTo: last.id }),
  );
  assert.throws(() => next.conversations.remove("main"));
  assert.equal(next.s.search("周四交付").length, 2);
});
test("forgetting retracts model access through tools, compaction and branches", async (ctx) => {
  const { core } = fixture(ctx);
  core.conversations.send("main", input("记住 宁静山谷"));
  await idle(core);
  await slash(core, "main", "/compact");
  const memory = core.memory.owner()[0];
  await action(core, "main", "memory.forget", { id: memory.id });
  const tools = registry(core, "main", uid(), new AbortController().signal);
  assert.deepEqual(await tools.history_search.call({ query: "宁静山谷" }), []);
  assert.doesNotMatch(
    JSON.stringify(
      core.conversations.new({
        forkFrom: {
          conversationId: "main",
          throughSeq: core.s.need("main").lastSeq,
        },
      }),
    ),
    /宁静山谷/,
  );
  const row = core.conversations.send("main", input("你好"));
  assert.doesNotMatch(
    JSON.stringify(core.conversations.context(core.s.msg(row.messageId))),
    /宁静山谷/,
  );
});
test("only one approval decision may commit after restart and interrupted operations are not replayed", async (ctx) => {
  const { core, restart } = fixture(ctx);
  const row = core.approval("main", "mcp", "外部调用", { name: "example" });
  const op = core.s.put("operation", {
    conversationId: "main",
    status: "running",
  });
  const next = await restart();
  assert.equal(next.s.need(op.id).status, "needs_review");
  await assert.rejects(next.decide(row.id, true, "changed", row.revision));
  await next.decide(row.id, false, row.hash, row.revision);
  await assert.rejects(next.decide(row.id, true, row.hash, row.revision));
});
test("unknown conditions discard effects, workers lack authoring and dispatch tools", async (ctx) => {
  const { core } = fixture(ctx);
  const root = {
    type: "sequence",
    children: [
      { type: "remind", template: "x" },
      { type: "condition", path: "event.value", op: "eq", value: 4 },
    ],
  };
  assert.deepEqual(tick(root, {}).plan, []);
  const work = core.task("main", "临时");
  const tools = registry(core, "main", uid(), new AbortController().signal, {
    worker: work,
  });
  for (const name of [
    "skill_learn",
    "tree_evolve",
    "agent_spawn",
    "chat_open",
    "history_search",
  ])
    assert.equal(tools[name], undefined);
  core.tree.save("main", "禁止提醒", {
    on: "notify_owner",
    phase: "before_action",
    parent: "safety",
    root: { type: "stop" },
  });
  await assert.rejects(
    registry(
      core,
      "main",
      uid(),
      new AbortController().signal,
    ).notify_owner.call({ title: "x", body: "y" }),
  );
  assert.equal(core.s.all("inbox").length, 0);
});
test("reminders and re-delivered events execute once without a model", async (ctx) => {
  const { core } = fixture(ctx);
  const at = Date.now() + 2000;
  core.schedule("main", "会议", at);
  await core.poll(at);
  await core.poll(at + 1200);
  const rule = core.tree.save("main", "会议规则", {
    on: "meeting.created",
    root: { type: "remind", template: "跟进 {{event.title}}" },
  });
  const event = { kind: "meeting.created", id: "first", title: "评审" };
  await core.fire("main", event);
  await core.fire("main", event);
  await action(core, "main", "rule.disable", { id: rule.id });
  await core.fire("main", { ...event, id: "second" });
  assert.equal(core.s.all("inbox").length, 2);
  assert.ok(core.s.all("inbox").some((r) => r.body === "跟进 评审"));
  assert.deepEqual(
    core.s.messages("main").map((m) => m.text),
    ["Reminder · 会议"],
  );
  assert.equal(core.s.all("run").length, 0);
});
test("sandbox timeouts terminate execution, and a failed independent check pauses the affected version", async (ctx) => {
  const { core } = fixture(ctx);
  await assert.rejects(
    runProgram(
      {
        program: "export async function main(){while(true){}}",
      },
      "program",
      {},
      core.s.home,
      new AbortController().signal,
      150,
    ),
    /timed out/,
  );
  const skill = core.skills.learn("main", {
    title: "复核",
    description: "验证已知错误的计算结果",
    program: 'export function main(){return {status:"ok",data:{total:100}}}',
    test: "export function main(){return true}",
    check:
      "export function main({input,result}){return input.total===result.data.total}",
  });
  await authorizeSkill(core, skill.id);
  await core.skills.test("main", skill.id);
  await action(core, "main", "skill.enable", { id: skill.id });
  await core.skills.execute("main", skill.id, { total: 100 });
  assert.equal(core.s.need(skill.id).history.length, 1);
  for (const total of [200, 300, 400, 500])
    await assert.rejects(
      core.skills.execute("main", skill.id, { total }),
      /Result check failed/,
    );
  assert.equal(core.s.need(skill.id).enabled, false);
  assert.equal(core.s.need(skill.id).history.length, 5);
  await assert.rejects(
    core.skills.execute("main", skill.id, { total: 100 }),
    /disabled/,
  );
});
test("verified personal skills handle events once across restarts and flag missing input", async (ctx) => {
  const { core, restart } = fixture(ctx);
  const skill = core.skills.learn("main", personalSkill);
  await authorizeSkill(core, skill.id);
  const tested = await core.skills.test("main", skill.id);
  assert.equal(tested.tested.ok, true, tested.tested.reason);
  await action(core, "main", "skill.enable", { id: skill.id });
  core.tree.save("main", "整理到期事项", {
    on: "schedule.due",
    root: { type: "skill", skillId: skill.skillId },
  });
  const event = { kind: "schedule.due", id: uid(), title: " 还书 " };
  await core.fire("main", event);
  const next = await restart();
  await next.fire("main", event);
  assert.equal(
    next.s.all("skillRun").filter((r) => r.skill === skill.id).length,
    1,
  );
  assert.equal(next.s.messages("main").length, 0);
  await next.fire("main", { kind: event.kind, id: uid(), title: "" });
  assert.equal(
    next.s.all("inbox").filter((row) => row.body.includes("请补充事项")).length,
    1,
  );
  assert.equal(next.s.all("run").length, 0);
});
