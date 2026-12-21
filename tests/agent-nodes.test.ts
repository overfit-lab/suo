import test from "node:test";
import assert from "node:assert/strict";
import { action } from "../packages/core/commands.ts";
import type { Suo } from "../packages/core/index.ts";
import { registry } from "../packages/tools/index.ts";
import { uid } from "../packages/storage/index.ts";
import { fixture, idle, input } from "./fixture.ts";
import { testModel } from "./assistant.ts";

const other = "pi/openai/gpt-4.1-mini";
const setAgent = (core: Suo, id: string, agent: string | null) =>
  action(core, "main", "tree.agent", {
    id,
    agent,
    expectedRevision: core.tree.root().revision,
  });

test("a built-in agent selection persists and clearing it restores the chat's own model and effort", async (ctx) => {
  const { core, restart } = fixture(ctx);
  core.s.patch("main", {
    backend: testModel,
    model: "original",
    effort: "high",
  });
  await setAgent(core, "owner_message", other);
  core.tree.toggle("personal_context", false, core.tree.root().revision);
  const next = await restart();
  const calls: unknown[] = [];
  next.runtime.run = async ({ backend, selection }) => {
    calls.push([backend, selection?.model, selection?.effort]);
    return "收到";
  };
  next.submit("main", input("先处理"), "web");
  await idle(next);
  assert.equal(next.s.messages("main").at(-1)?.meta.backend, other);
  assert.equal(next.s.all("run")[0].backend, other);
  assert.equal(next.s.need("main").backend, testModel);
  await setAgent(next, "owner_message", null);
  next.submit("main", input("继续处理"), "web");
  await idle(next);
  assert.deepEqual(calls, [
    [other, null, null],
    [testModel, "original", "high"],
  ]);
});

test("a rule can select an adapter for a single message and preserves the conversation on return", async (ctx) => {
  const { core } = fixture(ctx);
  core.runtime.adapters.fixture = ["fixture"];
  core.tree.save("main", "指定助手", {
    on: "message.received",
    root: {
      type: "sequence",
      children: [
        { type: "condition", path: "event.text", op: "eq", value: "特例" },
        { type: "agent", agent: "fixture", reason: "回答特例" },
      ],
    },
  });
  const calls: unknown[] = [];
  core.runtime.run = async ({ backend, context }) => {
    calls.push([
      backend,
      context.instructions,
      JSON.stringify(context.history).includes("特例结果"),
    ]);
    return "特例结果";
  };
  for (const text of ["特例", "继续"]) {
    core.submit("main", input(text), "web");
    await idle(core);
  }
  assert.deepEqual(calls, [
    ["fixture", "回答特例", false],
    [testModel, undefined, true],
  ]);
});

test("task and queued follow-up nodes select their own agents without changing the task default", async (ctx) => {
  const { core } = fixture(ctx);
  await setAgent(core, "task_request", other);
  await setAgent(core, "intention_request", other);
  await setAgent(core, "agent_request", testModel);
  const agents: string[] = [];
  core.runtime.run = async ({ backend }) => {
    agents.push(backend);
    return "处理结果";
  };
  const task = core.task("main", "汇总", { auto: true, notify: "none" });
  await idle(core);
  assert.equal(core.s.need(core.s.need(task.id).runId).backend, other);
  assert.equal(core.s.need(task.id).backend, testModel);
  core.s.patch("preferences", { values: { ...core.s.prefs(), quiet: "" } });
  await core.fire("main", { kind: "intention.due", title: "跟进" });
  await idle(core);
  assert.deepEqual(agents, [other, other]);
});

test("agent configuration follows approvals, scope, and optimistic concurrency", async (ctx) => {
  const { core } = fixture(ctx);
  const tools = registry(core, "main", uid(), AbortSignal.timeout(10000));
  const peer = core.chats.new({ title: "其他聊天" });
  assert.equal(
    registry(core, peer.id, uid(), AbortSignal.timeout(10000)).tree_set_agent,
    undefined,
  );
  assert.ok(
    (await tools.agent_list.call({ background: true })).includes(other),
  );
  const respond = (allow: boolean) => {
    const [approval] = core.s.byStatus("approval", "pending");
    assert.match(approval.title, /gpt-4.1-mini/);
    return core.decide(approval.id, allow, approval.hash, approval.revision);
  };
  const args = { id: "owner_message", agent: other, revision: 0 };
  const denied = tools.tree_set_agent.call(args);
  await respond(false);
  await assert.rejects(denied, /[Aa]uthoriz/);
  assert.equal(core.tree.root().revision, 0);
  const allowed = tools.tree_set_agent.call(args);
  await respond(true);
  await allowed;
  assert.equal(
    core.tree.decide("event", "message.received", "main", {}).agent,
    other,
  );
  await assert.rejects(
    action(core, "main", "tree.agent", {
      ...args,
      agent: null,
      expectedRevision: 0,
    }),
    /已变更/,
  );
  const local = tools.tree_evolve.call({
    title: "本地分支",
    definition: {
      on: "message.received",
      root: { type: "agent", agent: other },
    },
  });
  await respond(true);
  assert.equal((await local).spec.scope.conversationId, "main");
});

test("invalid agents are rejected and parallel branches can use different agents", async (ctx) => {
  const { core } = fixture(ctx);
  core.runtime.adapters.fixture = ["fixture"];
  await setAgent(core, "task_request", "fixture");
  await assert.rejects(setAgent(core, "personal_context", other), /助手节点/);
  await assert.rejects(setAgent(core, "owner_message", "missing"), /connected/i);
  for (const agent of [other, testModel])
    core.tree.save("main", agent, {
      parent: "root",
      on: "message.received",
      root: {
        type: "sequence",
        children: [
          { type: "remind", template: "提前执行" },
          { type: "agent", agent },
        ],
      },
    });
  const agents = new Set<string>();
  core.runtime.run = async ({ backend }) => {
    agents.add(backend);
    return "完成";
  };
  await core.fire("main", { kind: "message.received" });
  assert.deepEqual(agents, new Set([other, testModel]));
  assert.equal(core.s.all("inbox").length, 2);
  assert.equal(core.s.all("execution").length, 2);
});
test("queued work checks the selected agent when the chat has no configured assistant", async (ctx) => {
  const { core } = fixture(ctx);
  core.s.patch("preferences", {
    values: { ...core.s.prefs(), "agent.default": "", quiet: "" },
  });
  core.s.patch("main", { backend: "" });
  const calls: string[] = [];
  core.runtime.run = async ({ backend }) => {
    calls.push(backend);
    return "完成";
  };
  await setAgent(core, "agent_request", other);
  await core.fire("main", { kind: "intention.due", title: "指定助手跟进" });
  await idle(core);
  assert.deepEqual(calls, [other]);
  await setAgent(core, "agent_request", null);
  await core.fire("main", { kind: "intention.due", title: "需要用户跟进" });
  await idle(core);
  assert.deepEqual(calls, [other]);
  assert.equal(core.s.all("inbox")[0].body, "需要用户跟进");
});
