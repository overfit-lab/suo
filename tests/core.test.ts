import { meetingRule as spec } from "../packages/contracts/examples.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { action, slash } from "../packages/core/commands.ts";
import { uid } from "../packages/storage/index.ts";
import { registry } from "../packages/tools/index.ts";
import { testModel } from "./assistant.ts";
import { fixture, idle, input } from "./fixture.ts";
test("editing a turn replaces the suffix atomically and rebuilds the next prompt", async (ctx) => {
  const { core, restart } = fixture(ctx);
  const { chats, s } = core;
  const { id } = chats.new({ title: "周会" });
  chats.send(id, input("项目 A，周一讨论"));
  await idle(core);
  const prefix = s.messages(id);
  const original = chats.send(id, {
    ...input("废弃会议内容"),
    replyTo: prefix[1].id,
  });
  await idle(core);
  chats.send(id, input("项目 B，废弃分支内容"));
  await idle(core);
  const last = s.messages(id).at(-1)!;
  const fork = chats.new({
    mode: "fork",
    sourceConversationId: id,
    throughSeq: last.seq,
  });
  await slash(core, id, "/compact");
  const ref = await action(core, id, "chat.reference", {
    messageId: original.messageId,
    id: "main",
  });
  const body = {
    mode: "edit",
    messageId: original.messageId,
    clientMessageId: uid(),
    lastMessageId: last.id,
    text: "重新安排",
  };
  const before = s.cursor();
  assert.throws(() => chats.rewind(id, { ...body, text: "   " }));
  assert.equal(s.cursor(), before);
  assert.equal(s.messages(id).at(-1)?.id, last.id);
  const replaced = chats.rewind(id, body);
  assert.deepEqual(chats.rewind(id, body), replaced);
  assert.equal(s.queue().length, 1);
  assert.equal(chats.reference(ref), null);
  assert.deepEqual(s.messages(id).slice(0, 2), prefix);
  assert.equal(s.need(id).title, "周会");
  assert.equal(s.need(id).compactThrough, 0);
  assert.equal(s.need(fork.id).snapshot.at(-1).id, last.id);
  const next = s.msg(replaced.messageId!);
  const prompt = chats.context(next);
  assert.equal(prompt.quote?.id, prefix[1].id);
  assert.equal(next.seq, 3);
  assert.equal(next.text, body.text);
  assert.equal(prompt.topic?.title, "项目 A");
  assert.doesNotMatch(JSON.stringify(prompt), /废弃|项目 B/);
  assert.equal(s.search("废弃会议内容").length, 0);
  assert.throws(
    () => chats.send(id, { ...input("过期草稿"), historyRevision: 0 }),
    /已回退/,
  );
  await idle(core);
  const reopened = await restart();
  assert.equal(reopened.s.messages(id).length, 4);
  assert.doesNotMatch(reopened.s.messages(id).at(-1)!.text, /废弃/);
});
test("rewind guards pending and stale writes, keeps the selected answer, and can resend a failed attachment", async (ctx) => {
  const { core } = fixture(ctx);
  const { s, chats } = core;
  const { id } = chats.new({});
  const first = chats.send(id, input("原来的标题"));
  const rollback = {
    mode: "rewind",
    messageId: first.messageId,
    lastMessageId: first.messageId,
    clientMessageId: uid(),
  };
  assert.throws(() => chats.rewind(id, rollback), /排队/);
  await idle(core);
  const response = s.messages(id).at(-1)!;
  assert.throws(() => chats.rewind(id, rollback), /新消息/);
  const file = chats.file(id, "资料.txt", Buffer.from("内容"));
  const original = chats.send(id, {
    ...input(""),
    attachmentIds: [file.id],
    replyTo: response.id,
  });
  s.updateMessage(original.messageId, "failed");
  const failed = s.add(id, "system", "出错了", {
    error: true,
    replyTo: original.messageId,
  });
  const foreign = s.add("main", "user", "其他聊天", {}, "web");
  assert.throws(
    () =>
      chats.rewind(id, {
        ...rollback,
        lastMessageId: failed.id,
        messageId: foreign.id,
      }),
    /不属于/,
  );
  const retry = chats.rewind(id, {
    ...rollback,
    lastMessageId: failed.id,
    messageId: failed.id,
    mode: "retry",
  });
  const resent = s.msg(retry.messageId!);
  assert.deepEqual(resent.meta.files, [file.id]);
  assert.equal(resent.meta.replyTo, response.id);
  s.updateMessage(resent.id, "cancelled");
  chats.rewind(id, {
    ...rollback,
    lastMessageId: resent.id,
    messageId: response.id,
    clientMessageId: uid(),
  });
  assert.equal(s.messages(id).at(-1)?.id, response.id);
  assert.equal(s.need(id).preview, response.text);
  chats.rewind(id, {
    ...rollback,
    lastMessageId: response.id,
    clientMessageId: uid(),
  });
  assert.equal(s.messages(id).length, 0);
  assert.equal(s.need(id).lastSeq, 0);
  chats.send(id, input("新的标题"));
  assert.equal(s.need(id).title, "新的标题");
});
test("composer accepts concurrent read updates but rejects a stale permission change", (ctx) => {
  const { core } = fixture(ctx);
  core.s.patch("main", { read: 123 });
  const change = {
    backend: testModel,
    permission: "plan",
    expectedAgentRevision: 0,
  };
  assert.equal(core.chats.change("main", change).permission, "plan");
  assert.throws(
    () => core.chats.change("main", { ...change, permission: "ask" }),
    /助手设置已更新/,
  );
});
test("read-only chat skips mutations and message actions, scoped to the selected assistant", async (ctx) => {
  const { core } = fixture(ctx);
  core.chats.change("main", { backend: testModel, permission: "plan" });
  const spec = {
    on: "message.received",
    root: { type: "remind", template: "已触发" },
  };
  const result = await action(core, "main", "rule.preview", { spec });
  assert.equal(result.plan[0].text, "已触发");
  assert.equal(core.s.all("rule").length, 0);
  await action(core, "main", "rule.save", { title: "测试", spec });
  core.chats.send("main", input("记住 测试"));
  await idle(core);
  assert.match(core.s.messages("main").at(-1)!.text, /只读/);
  assert.equal(core.memory.owner().length, 0);
  assert.equal(core.s.all("execution").length, 0);
  const changed = core.chats.change("main", {
    backend: "fixture",
    model: "example",
    effort: "high",
  });
  assert.equal(changed.permission, null);
  assert.equal(core.chats.change("main", { model: "next" }).effort, null);
});
test("Chinese lexical recall resolves a unique past decision and asks before acting on ambiguous evidence", async (ctx) => {
  const { core } = fixture(ctx);
  for (const text of [
    "项目 B，原型先做移动端",
    "项目 A，后端就用 TypeScript",
    "那个原型做到哪了？",
  ]) {
    core.chats.send("main", input(text));
    await idle(core);
  }
  const answer = core.s.messages("main").at(-1)!;
  assert.match(answer.text, /移动端/);
  assert.match(answer.text, /还没有相关任务/);
  assert.doesNotMatch(answer.text, /TypeScript/);
  for (const text of ["项目 A，原型先做网页端", "待办 修改之前那个原型"]) {
    core.chats.send("main", input(text));
    await idle(core);
  }
  assert.match(core.s.messages("main").at(-1)!.text, /还是/);
  assert.equal(core.s.all("task").length, 0);
});
test("slash approval is tied to the exact preview revision", async (ctx) => {
  const { core } = fixture(ctx);
  const item = core.approval("main", "mcp", "待确认", { name: "fixture" });
  const command = "/deny " + item.id;
  const preview = await slash(core, "main", command);
  assert.ok("hash" in preview && typeof preview.revision === "number");
  core.s.patch(item.id, { title: "已变化" });
  await assert.rejects(
    slash(core, "main", command, true, {
      hash: preview.hash,
      revision: preview.revision,
    }),
  );
  assert.equal(core.s.need(item.id).status, "pending");
});
test("agent skill authoring preserves known-good version when revision fails and invalidates a spent proof", async (ctx) => {
  const { core } = fixture(ctx);
  if (core.skills.engine === "unavailable") return ctx.skip("No sandbox");
  const tools = registry(core, "main", uid(), new AbortController().signal);
  const draft = {
    title: "计算",
    description: "平方",
    program:
      'export function main({number}){return {status:"ok",data:{square:number**2}}}',
    test: `import {main as run} from './program.mjs';export function main(){return run({number:4}).data.square===16}`,
  };
  const { id } = await tools.skill_learn.call(draft);
  const tested = await tools.skill_test.call({ id });
  assert.equal(tested.status, "provisional");
  const proof = await action(core, "main", "skill.verify", {
    id,
    input: { number: 9 },
  });
  assert.equal(proof.result.data.square, 81);
  const args = { id, run: proof.run, passed: true };
  await action(core, "main", "skill.confirm", args);
  await assert.rejects(action(core, "main", "skill.confirm", args));
  const revised = await tools.skill_learn.call({
    ...draft,
    priorId: id,
    test: "export function main(){return false}",
  });
  assert.equal(revised.version, 2);
  assert.equal(
    (await tools.skill_test.call({ id: revised.id })).tested.ok,
    false,
  );
  assert.equal(core.s.need(id).enabled, true);
  await action(core, "main", "config", {
    values: { "learning.mode": "frozen" },
  });
  await assert.rejects(tools.skill_learn.call(draft));
  assert.deepEqual((await core.skills.execute(id, { number: 3 })).data, {
    square: 9,
  });
  await action(core, "main", "skill.disable", { id });
  await assert.rejects(core.skills.execute(id, { number: 2 }));
});
test("an agent-authored message rule consumes just its matching input with the backend disabled", async (ctx) => {
  const { core } = fixture(ctx);
  const tools = registry(core, "main", uid(), new AbortController().signal);
  await tools.tree_evolve.call({
    title: "收件确认",
    definition: {
      on: "message.received",
      root: {
        type: "sequence",
        children: [
          {
            type: "condition",
            path: "event.text",
            op: "eq",
            value: "收件确认",
          },
          { type: "remind", template: "已确认 · {{event.source}}" },
        ],
      },
    },
  });
  let calls = 0;
  core.runtime.run = async () => {
    calls++;
    return "未命中";
  };
  const ack = core.chats.send("main", input("收件确认"), "cli");
  await idle(core);
  const reply = core.s.messages("main").at(-1)!;
  assert.equal(reply.meta.replyTo, ack.messageId);
  assert.equal(reply.text, "已确认 · cli");
  assert.equal(calls, 0);
  core.chats.send("main", input("其他"));
  await idle(core);
  assert.equal(calls, 1);
});
test("meeting rule fires once on a conflict, stays deterministic otherwise", async (ctx) => {
  const { core } = fixture(ctx);
  core.tree.save("main", "会前处理", spec);
  const now = Date.now();
  core.meeting("main", "评审", now + 600000);
  await core.poll(now + 1);
  await core.poll(now + 2);
  assert.equal(core.s.all("inbox").length, 1);
  assert.equal(core.s.queue().length, 0);
  assert.equal(core.s.all("run").length, 0);
  core.meeting("main", "设计讨论", now + 700000);
  await core.poll(now + 100001);
  await core.poll(now + 100002);
  assert.equal(core.s.queue().length, 1);
  assert.match(core.s.queue()[0].text, /撞会/);
  const event = {
    kind: spec.on,
    meetingId: "more",
    startsAt: now,
    title: "周会",
  };
  await core.fire("main", event);
  assert.match(
    core.s.all("inbox").find((row) => row.body.includes("周会"))!.body,
    /待核实/,
  );
});
