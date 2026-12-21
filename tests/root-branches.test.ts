import test from "node:test";
import assert from "node:assert/strict";
import { action } from "../packages/core/commands.ts";
import { registry } from "../packages/tools/index.ts";
import { uid } from "../packages/storage/index.ts";
import { fixture, idle, input } from "./fixture.ts";
import type { Suo } from "../packages/core/index.ts";

const when = (value: string, ...steps: object[]) => ({
  parent: "root",
  on: "message.received",
  root: {
    type: "sequence",
    children: [
      { type: "condition", path: "event.text", op: "contains", value },
      ...steps,
    ],
  },
});
const chatMessage = (template: string) => ({ type: "message", template });
async function send(core: Suo, text: string, chat = "main") {
  core.submit(chat, input(text), "web");
  await idle(core);
  return core.s.messages(chat).at(-1)?.text;
}

test("owner-created root branches handle events, survive a restart and allow default dispatch on a miss", async (ctx) => {
  const { core, restart } = fixture(ctx);
  const branch = await action(core, "main", "rule.save", {
    title: "项目入口",
    spec: when("链接", chatMessage("请打开项目主页")),
  });
  const next = await restart();
  assert.ok(next.tree.root().children.some((c) => c.id === branch.id));
  const calls: string[] = [];
  next.runtime.run = async (req) => {
    calls.push(req.input);
    return "助手已回复";
  };
  const another = next.chats.new({ title: "其他聊天" });
  assert.equal(await send(next, "项目链接", another.id), "请打开项目主页");
  assert.ok(next.tree.overview().lit.includes(`${branch.id}.1`));
  assert.deepEqual(calls, []);
  assert.equal(await send(next, "普通问题"), "助手已回复");
  assert.ok(next.tree.overview().lit.includes("owner_message"));
  assert.ok(!next.tree.overview().lit.includes(branch.id));
  assert.deepEqual(calls, ["普通问题"]);
  const latest = next.s.need(branch.id);
  await action(next, "main", "rule.disable", {
    id: branch.id,
    expectedRevision: latest.revision,
  });
  assert.equal(await send(next, "项目链接"), "助手已回复");
  await assert.rejects(
    action(next, "main", "rule.save", {
      title: "旧编辑",
      id: branch.id,
      spec: branch.spec,
      expectedRevision: latest.revision,
    }),
    /已变更/,
  );
});

test("an assistant can create and edit a top-level subtree scoped to its own chat", async (ctx) => {
  const { core } = fixture(ctx);
  const peer = core.chats.new({ title: "其他聊天" });
  const tools = (chat: string) =>
    registry(core, chat, uid(), AbortSignal.timeout(10000));
  const mine = tools("main"),
    other = tools(peer.id);
  const row = await mine.tree_evolve.call({
    title: "自定义分支",
    definition: when("标记", chatMessage("第一版")),
  });
  assert.ok(
    (await mine.tree_get.call({})).children.some(
      (c: { id: string }) => c.id === row.id,
    ),
  );
  assert.match(
    JSON.stringify(await other.tree_get.call({})),
    /自定义分支|第一版/,
  );
  const update = {
    id: row.id,
    revision: row.revision,
    title: row.title,
    definition: when("标记", chatMessage("第二版")),
  };
  // Side-chat agent editing the global tree in auto mode requires user approval.
  const pendingSideEdit = other.tree_evolve.call(update);
  const [approval] = core.s.byStatus("approval", "pending");
  assert.ok(approval);
  await core.decide(approval.id, false, approval.hash, approval.revision);
  await assert.rejects(pendingSideEdit, /[Aa]uthoriz/);
  const changed = await mine.tree_evolve.call(update);
  assert.equal(await send(core, "标记"), "第二版");
  assert.equal(await send(core, "标记", peer.id), "第二版");
  const reverted = await action(core, "main", "rule.rollback", {
    id: row.id,
    expectedRevision: core.s.need(row.id).revision,
    version: changed.version - 1,
  });
  assert.equal(reverted.spec.parent, "root");
  assert.equal(await send(core, "标记"), "第一版");
});

test("matching siblings start independent assistant turns and resume their own sequences", async (ctx) => {
  const { core } = fixture(ctx);
  core.tree.toggle("owner_message", false, 0);
  const calls: string[] = [];
  core.runtime.run = async (req) => {
    assert.deepEqual(
      core.s
        .messages("main")
        .filter((m) => m.role === "system")
        .map((m) => m.text),
      ["甲", "乙"],
    );
    calls.push(req.context.instructions!);
    return "综合回复";
  };
  for (const [order, text] of [
    [20, "乙"],
    [10, "甲"],
  ] as const)
    core.tree.save("main", text, {
      ...when(
        "处理",
        chatMessage(text),
        { type: "agent", reason: text },
        chatMessage(text + "完成"),
      ),
      order,
    });
  core.tree.save("main", "默认分发", {
    on: "message.received",
    root: chatMessage("默认回复"),
  });
  await send(core, "处理");
  assert.deepEqual(calls, ["甲", "乙"]);
  assert.deepEqual(
    core.s
      .messages("main")
      .filter((m) => m.role === "system")
      .map((m) => m.text),
    ["甲", "乙", "甲完成", "乙完成"],
  );
  assert.equal(await send(core, "普通消息"), "默认回复");
});

test("root placement never grants new actions or bypasses safety checks, scope or learning settings", async (ctx) => {
  const { core } = fixture(ctx);
  const rule = core.tree.save("main", "限制操作", {
    parent: "root",
    phase: "before_action",
    on: "agent_run",
    root: { type: "stop" },
  });
  core.tree.save("main", "自定义处理", when("触发", { type: "agent" }));
  core.runtime.run = async () => "意外运行";
  assert.match((await send(core, "触发")) || "", /限制操作/);
  assert.throws(() =>
    core.tree.save("main", "错误位置", {
      parent: "safety",
      on: "message.received",
      root: chatMessage("错误"),
    }),
  );
  assert.throws(() =>
    core.tree.save("main", "越权", {
      parent: "root",
      phase: "before_action",
      on: "agent_run",
      root: chatMessage("错误"),
    }),
  );
  const tools = registry(core, "main", uid(), AbortSignal.timeout(10000));
  await assert.rejects(
    tools.tree_evolve.call({
      id: rule.id,
      revision: rule.revision,
      title: rule.title,
      definition: { ...rule.spec, root: { type: "nothing" } },
    }),
  );
  await action(core, "main", "config", { values: { "learning.mode": "off" } });
  assert.throws(
    () => core.tree.evaluate("before_action", "agent_run", "main", {}),
    /限制操作/,
  );
  assert.equal(
    core.tree.evaluate("event", "message.received", "main", {
      event: { text: "触发" },
    }).length,
    0,
  );
  await assert.rejects(
    tools.tree_evolve.call({
      title: "暂停",
      definition: when("测试", chatMessage("测试")),
    }),
    /已暂停/,
  );
});

test("moving an existing rule between dispatch and the root changes how it handles messages", async (ctx) => {
  const { core } = fixture(ctx);
  core.tree.save("main", "常规回复", {
    on: "message.received",
    order: 1,
    root: chatMessage("常规回复"),
  });
  const spec = when("报销", chatMessage("保留发票"));
  const branch = core.tree.save("main", "发票", {
    ...spec,
    parent: "dispatch",
  });
  const move = (parent: string) =>
    core.tree.save(
      "main",
      branch.title,
      { ...spec, parent },
      branch.id,
      core.s.need(branch.id).revision,
    );
  assert.equal(await send(core, "报销"), "常规回复");
  move("root");
  assert.equal(await send(core, "报销"), "保留发票");
  move("dispatch");
  assert.equal(await send(core, "报销"), "常规回复");
});

test("interrupting a tree cancels the following actions for every waiting branch", async (ctx) => {
  const { core } = fixture(ctx);
  for (const name of ["甲", "乙"])
    core.tree.save(
      "main",
      name,
      when(
        "处理",
        { type: "agent", reason: name },
        chatMessage(name + "已处理"),
      ),
    );
  const controller = new AbortController();
  await assert.rejects(
    core.fire("main", { kind: "message.received", text: "处理" }, "event", {
      fallback: core.s.prefs()["agent.default"],
      signal: controller.signal,
      run: async () => controller.abort(),
    }),
    { name: "AbortError" },
  );
  assert.equal(core.s.byStatus("execution", "running").length, 0);
  assert.equal(core.s.byStatus("execution", "cancelled").length, 2);
  assert.ok(core.s.messages("main").every((m) => !m.text.includes("已处理")));
});
