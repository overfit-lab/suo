import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { action, slash } from "../packages/core/commands.ts";
import { uid } from "../packages/storage/index.ts";
import { tick } from "../packages/behavior/index.ts";
import { registry } from "../packages/tools/index.ts";
import { runProgram } from "../packages/skills/index.ts";
import { fixture, idle, input } from "./fixture.ts";
test("explicit cross-chat references are live until source deletion", async (ctx) => {
  const { core } = fixture(ctx);
  const from = core.chats.new({ title: "来源" });
  const msg = core.s.add(from.id, "assistant", "结论一");
  const row = await action(core, from.id, "chat.reference", {
    id: "main",
    messageId: msg.id,
  });
  assert.equal(core.chats.reference(row)?.text, "结论一");
  core.chats.remove(from.id);
  assert.equal(core.chats.reference(row), null);
  assert.throws(() => core.chats.send(from.id, input("未知目标")));
});
test("fixture A to B to independent C and back preserves both decisions and artifacts", async (ctx) => {
  const { core } = fixture(ctx);
  for (const text of [
    "项目 A 的后端就用 TypeScript。数据库下次再定。",
    "今天说项目 B，它的原型先做移动端。",
  ]) {
    core.chats.send("main", input(text));
    await idle(core);
  }
  const attachmentIds = ["a", "b", "c"].map(
    (name) =>
      core.chats.file(
        "main",
        name + ".csv",
        Buffer.from("name,price\n" + name + ",42\n"),
      ).id,
  );
  core.chats.send("main", {
    ...input("插个事，帮我把这三份报价整理成表，叫 C。"),
    attachmentIds,
  });
  await idle(core);
  const task = core.s.all("task")[0];
  assert.ok(!task.topic);
  assert.equal(task.status, "completed");
  core.chats.send("main", input("回到 A，数据库就用 SQLite。"), "cli");
  await idle(core);
  const last = core.s.messages("main").at(-1)!;
  assert.match(last.text, /TypeScript/);
  assert.match(last.text, /SQLite/);
  assert.doesNotMatch(last.text, /移动端/);
  assert.equal(core.s.all("topic").length, 2);
});
test("stopping one running conversation does not cancel a parallel reply or a queued input", async (ctx) => {
  const { core } = fixture(ctx);
  const other = core.chats.new({});
  core.runtime.run = async (req) => {
    if (req.input === "慢") await sleep(1500, null, { signal: req.signal });
    return "完成 " + req.input;
  };
  core.chats.send("main", input("慢"));
  core.chats.send("main", input("排队"));
  core.chats.send(other.id, input("并行"));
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
  const ack = core.chats.send("main", body);
  core.chats.send("main", input("记住 蓝色"), "cli");
  await idle(core);
  const next = await restart();
  assert.deepEqual(next.chats.send("main", body), ack);
  assert.throws(() => next.chats.send("main", { ...body, text: "另一个任务" }));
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
test("topic checkpoints survive other work and restart, forks have a fixed cutoff", async (ctx) => {
  const { core, restart } = fixture(ctx);
  for (const text of [
    "项目A，决定周四交付",
    "项目B，决定周五交付",
    "待办 补文档",
  ]) {
    core.chats.send("main", input(text));
    await idle(core);
  }
  const next = await restart();
  next.chats.send("main", input("回到项目A"));
  await idle(next);
  const last = next.s.messages("main").at(-1)!;
  assert.match(last.text, /周四/);
  assert.doesNotMatch(last.text, /周五/);
  const branch = next.chats.new({
    mode: "fork",
    sourceConversationId: "main",
    throughSeq: 2,
  });
  assert.equal(branch.snapshot.length, 2);
  assert.equal(next.s.messages(branch.id).length, 0);
  assert.throws(() =>
    next.chats.send(branch.id, { ...input("继续"), replyTo: last.id }),
  );
  assert.throws(() => next.chats.remove("main"));
  assert.equal(next.s.search("周四交付").length, 3);
});
test("forgetting retracts model access through tools, compaction and branches", async (ctx) => {
  const { core } = fixture(ctx);
  core.chats.send("main", input("记住 宁静山谷"));
  await idle(core);
  await slash(core, "main", "/compact");
  const memory = core.memory.owner()[0];
  await action(core, "main", "memory.forget", { id: memory.id });
  const tools = registry(core, "main", uid(), new AbortController().signal);
  assert.deepEqual(await tools.history_search.call({ query: "宁静山谷" }), []);
  assert.doesNotMatch(
    JSON.stringify(
      core.chats.new({
        mode: "fork",
        sourceConversationId: "main",
        throughSeq: 2,
      }),
    ),
    /宁静山谷/,
  );
  const row = core.chats.send("main", input("你好"));
  assert.doesNotMatch(
    JSON.stringify(core.chats.context(core.s.msg(row.messageId))),
    /宁静山谷/,
  );
});
test("only one approval decision may commit after restart and interrupted operations are not replayed", async (ctx) => {
  const { core, restart } = fixture(ctx);
  const row = core.approval("main", "mcp", "外部调用", { name: "example" });
  const op = core.s.put("operation", { chat: "main", status: "running" });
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
  assert.equal(core.s.messages("main").at(-1)?.text, "跟进 评审");
  assert.equal(core.s.all("run").length, 0);
});
test("fixture worker creates one downloadable file, reports into original conversation", async (ctx) => {
  const { core } = fixture(ctx);
  const files = ["a", "b"].map(
    (name) =>
      core.chats.file(
        "main",
        name + ".csv",
        Buffer.from("name,price\n" + name + ",4\n"),
      ).id,
  );
  const row = core.task("main", "汇总", { files, auto: true, relation: "sub" });
  await idle(core);
  const result = core.s.need(row.id);
  assert.equal(result.status, "completed");
  assert.equal(core.s.need(result.targetChat).parentId, "main");
  assert.match(core.chats.readFile(result.artifacts[0], "main"), /b,4/);
  assert.equal(core.s.messages("main").at(-1)?.meta.task, row.id);
});
test("missing isolation blocks skill execution", async () => {
  await assert.rejects(
    runProgram(
      { program: "export function main(){}" },
      "program",
      {},
      "unavailable",
    ),
    /隔离环境/,
  );
});
test("sandbox timeouts terminate execution, and a failed independent check pauses the affected version", async (ctx) => {
  const { core } = fixture(ctx);
  if (core.skills.engine === "unavailable") return ctx.skip("No sandbox");
  await assert.rejects(
    runProgram(
      {
        program:
          "export async function main(){await new Promise(resolve=>setTimeout(resolve,5000))}",
      },
      "program",
      {},
      core.skills.engine,
      undefined,
      false,
      150,
    ),
    /超时/,
  );
  const skill = core.skills.learn("main", {
    title: "复核",
    description: "验证已知错误的计算结果",
    program: 'export function main(){return {status:"ok",data:{total:100}}}',
    test: "export function main(){return true}",
    check:
      "export function main({input,result}){return input.total===result.data.total}",
  });
  await core.skills.test(skill.id);
  const proof = await action(core, "main", "skill.verify", {
    id: skill.id,
    input: { total: 100 },
  });
  assert.equal(core.s.need(skill.id).status, "provisional");
  await action(core, "main", "skill.confirm", {
    id: skill.id,
    run: proof.run,
    passed: true,
  });
  assert.equal(core.s.need(skill.id).history.length, 1);
  for (const total of [200, 300, 400, 500])
    await assert.rejects(
      core.skills.execute(skill.id, { total }),
      /结果检查未通过/,
    );
  assert.equal(core.s.need(skill.id).enabled, false);
  assert.equal(core.s.need(skill.id).history.length, 5);
  await assert.rejects(
    core.skills.execute(skill.id, { total: 100 }),
    /已经停用/,
  );
});
test("tested skill runs on CSV import after restart, dedupes files and groups invalid rows", async (ctx) => {
  const { core, restart } = fixture(ctx);
  if (core.skills.engine === "unavailable") return ctx.skip("No sandbox");
  const dir = mkdtempSync(join(tmpdir(), "suo-incoming-"));
  ctx.after(() => rmSync(dir, { force: true, recursive: true }));
  const project = await action(core, "main", "project.add", { title: "报价" });
  await action(core, "main", "project.bind", {
    id: project.id,
    directory: dir,
    confirmed: true,
    watch: true,
  });
  const skill = core.skills.learn("main", {
    title: "折扣",
    description: "人民币折扣",
    program: `export function main({row}){return row.currency==='CNY'?{status:'ok',data:{price:row.price*.8}}:{status:'needs_input',reason:'未知币种'}}`,
    test: `import {main as run} from './program.mjs';export function main(){return run({row:{price:10,currency:'CNY'}}).data.price===8}`,
    check: `export function main({result}){return [result].flat().every(item=>item.status!=='ok'||Number.isFinite(item.data.price))}`,
  });
  const tested = await core.skills.test(skill.id);
  assert.equal(tested.tested.ok, true, tested.tested.reason);
  const proof = await action(core, "main", "skill.verify", {
    id: skill.id,
    input: { row: { price: 100, currency: "CNY" } },
  });
  assert.equal(proof.result.data.price, 80);
  await action(core, "main", "skill.confirm", {
    id: skill.id,
    run: proof.run,
    passed: true,
  });
  core.tree.save("main", "报价导入", {
    on: "workspace.csv_imported",
    scope: { workspaceId: project.id },
    root: {
      type: "skill",
      each: "event.rows",
      skillId: skill.id,
      version: skill.version,
    },
  });
  const next = await restart();
  const csv = "price,currency\n100,CNY\n";
  writeFileSync(join(dir, "in.csv"), csv);
  await next.poll(Date.now() + 5000);
  writeFileSync(join(dir, "in.csv"), csv);
  await next.poll(Date.now() + 5000);
  assert.equal(next.s.all("file").length, 1);
  assert.match(next.chats.readFile(next.s.all("file")[0].id, "main"), /80,CNY/);
  writeFileSync(join(dir, "bad.csv"), "price,currency\n20,EUR\n90,USD");
  await next.poll(Date.now() + 5000);
  assert.equal(next.s.all("file").length, 1);
  assert.equal(
    next.s.all("inbox").filter((row) => row.body.includes("未知币种")).length,
    1,
  );
  assert.equal(next.s.all("run").length, 0);
});
