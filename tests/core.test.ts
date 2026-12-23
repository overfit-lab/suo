import { test } from "node:test";
import assert from "node:assert/strict";
import { action, slash } from "../packages/core/commands.ts";
import { uid } from "../packages/storage/index.ts";
import { registry } from "./tools.ts";
import { testModel } from "./assistant.ts";
import { fixture, idle, input } from "./fixture.ts";
test("editing a turn forks its prefix and keeps the original history and references", async (ctx) => {
  const { core, restart } = fixture(ctx);
  const { conversations: chats, s } = core;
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
    forkFrom: { conversationId: id, throughSeq: last.seq },
  });
  await assert.rejects(slash(core, id, "/compact"));
  const ref = await action(core, id, "conversation.reference", {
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
  assert.equal(chats.reference(ref)?.id, original.messageId);
  assert.deepEqual(s.messages(id).slice(0, 2), prefix);
  assert.equal(s.need(id).title, "周会");
  assert.equal(s.need(id).historyRevision ?? 0, 0);
  const seed = chats.seed(fork.id)!;
  assert.equal(seed.sourceConversationId, id);
  assert.equal(seed.throughSeq, last.seq);
  assert.match(seed.text, /废弃/);
  const next = s.msg(replaced.messageId!);
  const prompt = chats.context(next);
  assert.notEqual(replaced.conversationId, id);
  assert.equal(next.conversationId, replaced.conversationId);
  assert.match(prompt.seed!, /项目 A/);
  assert.equal(next.seq, 1);
  assert.equal(next.text, body.text);
  assert.doesNotMatch(JSON.stringify(prompt), /废弃|项目 B/);
  assert.ok(s.search("废弃会议内容").length);
  await idle(core);
  const reopened = await restart();
  assert.equal(reopened.s.messages(id).length, 6);
  assert.equal(reopened.s.messages(replaced.conversationId).length, 2);
});
test("rewind guards pending and stale writes, keeps the selected answer, and can resend a failed attachment", async (ctx) => {
  const { core } = fixture(ctx);
  const { s, conversations: chats } = core;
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
  assert.equal(resent.id, original.messageId);
  assert.deepEqual(resent.meta.files, [file.id]);
  assert.equal(resent.meta.replyTo, response.id);
  s.updateMessage(resent.id, "cancelled");
  chats.rewind(id, {
    ...rollback,
    lastMessageId: failed.id,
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
  assert.throws(
    () => chats.send(id, { ...input("过期草稿"), historyRevision: 0 }),
    /rewound/,
  );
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
  assert.equal(core.conversations.change("main", change).permission, "plan");
  assert.throws(
    () => core.conversations.change("main", { ...change, permission: "ask" }),
    /Assistant settings updated/,
  );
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
test("agent skill authoring admits self-tested skills and preserves known-good version when revision fails", async (ctx) => {
  const { core } = fixture(ctx);
  const tools = registry(core, "main", uid(), new AbortController().signal);
  const draft = {
    title: "计算",
    description: "平方",
    program:
      'export function main({number}){return {status:"ok",data:{square:number**2}}}',
    test: `import {main as run} from './program.mjs';export function main(){return run({number:4}).data.square===16}`,
  };
  const initial = await tools.skill_learn.call(draft);
  assert.equal(initial.id, (await tools.skill_list.call({}))[0].id);
  const admitted = core.s.need(initial.id, "skill");
  assert.equal(admitted.status, "provisional");
  assert.equal(admitted.enabled, true);
  assert.equal(admitted.tested?.ok, true);
  await assert.rejects(
    tools.skill_learn.call({
      ...draft,
      id: initial.id,
      test: "export function main(){return false}",
    }),
    /自测未通过/,
  );
  const unchanged = core.s.need(initial.id, "skill");
  assert.equal(unchanged.versions.length, 1);
  assert.equal(unchanged.enabled, true);
  assert.equal(unchanged.hash, admitted.hash);
  const revised = await tools.skill_learn.call({
    ...draft,
    id: initial.id,
    description: "平方值",
  });
  assert.equal(revised.id, initial.id);
  assert.equal(revised.pendingReview, undefined);
  assert.equal(core.s.need(initial.id, "skill").pendingVersion, null);
  const updated = core.s.need(initial.id, "skill");
  assert.equal(updated.versions.length, 2);
  assert.equal(updated.activeVersion, 2);
  assert.equal(updated.enabled, true);
  await action(core, "main", "config", {
    values: { "learning.mode": "frozen" },
  });
  await assert.rejects(
    tools.skill_learn.call({ ...draft, title: "另一个" }),
    /Learning is paused/,
  );
  assert.deepEqual(
    (await core.skills.execute("main", initial.id, { number: 3 })).data,
    { square: 9 },
  );
  await action(core, "main", "skill.disable", { id: initial.id });
  await assert.rejects(core.skills.execute("main", initial.id, { number: 2 }));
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
          { type: "message", template: "已确认 · {{event.source}}" },
        ],
      },
    },
  });
  let calls = 0;
  core.runtime.run = async () => {
    calls++;
    return "未命中";
  };
  const ack = core.conversations.send("main", input("收件确认"), "cli");
  await idle(core);
  const reply = core.s.messages("main").at(-1)!;
  assert.equal(reply.meta.replyTo, ack.messageId);
  assert.equal(reply.text, "已确认 · cli");
  assert.equal(calls, 0);
  core.conversations.send("main", input("其他"));
  await idle(core);
  assert.equal(calls, 1);
});
test("selector rule dedupes by schedule keys, stays deterministic on once, and falls back on unknown", async (ctx) => {
  const { core } = fixture(ctx);
  const calls: string[] = [];
  core.runtime.run = async (request) => {
    calls.push(request.input);
    return "建议";
  };
  core.tree.save("main", "日程分流", {
    on: "schedule.due",
    dedupeBy: ["event.scheduleId", "event.dueAt"],
    root: {
      type: "selector",
      children: [
        {
          type: "sequence",
          children: [
            { type: "condition", path: "event.repeat", op: "eq", value: "daily" },
            { type: "agent", reason: "请整理每日简报" },
          ],
        },
        {
          type: "sequence",
          children: [
            { type: "condition", path: "event.repeat", op: "eq", value: "once" },
            { type: "remind", template: "{{event.title}} 即将开始" },
          ],
        },
        { type: "remind", template: "{{event.title}} 重复类型待核实" },
      ],
    },
  });
  const now = Date.now();
  const once = core.schedule("main", "评审", now + 1000, "once");
  await core.poll(now + 1001);
  await core.poll(now + 1002);
  assert.equal(core.s.all("inbox").length, 1);
  assert.equal(core.s.queue().length, 0);
  assert.equal(core.s.all("run").length, 0);
  const daily = core.schedule("main", "早报", now + 2000, "daily");
  await core.poll(now + 2001);
  await core.poll(now + 2002);
  await idle(core);
  assert.equal(calls.length, 1);
  assert.match(calls[0], /每日简报/);
  await core.fire("main", {
    kind: "schedule.due",
    scheduleId: daily.id,
    dueAt: now + 2000,
    title: "早报",
    repeat: "daily",
  });
  assert.equal(calls.length, 1);
  await core.fire("main", {
    kind: "schedule.due",
    scheduleId: once.id,
    dueAt: now + 9000,
    title: "周会",
  });
  assert.match(
    core.s.all("inbox").find((row) => row.body.includes("周会"))!.body,
    /待核实/,
  );
});
