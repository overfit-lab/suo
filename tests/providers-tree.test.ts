import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  rmSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
  statSync,
  renameSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Suo } from "../packages/core/index.ts";
import { uid } from "../packages/storage/index.ts";
import { Credentials } from "../packages/storage/credentials.ts";
import { action } from "../packages/core/commands.ts";
import { registry } from "../packages/tools/index.ts";
function fixture(ctx: TestContext) {
  const home = mkdtempSync(join(tmpdir(), "suo-tree-"));
  const core = new Suo(home);
  ctx.after(async () => {
    await core.close();
    rmSync(home, { recursive: true, force: true });
  });
  return core;
}
test("approval leaves wait for a decision before effects and deny without executing", async (ctx) => {
  const core = fixture(ctx);
  core.tree.save(
    "main",
    "建任务前审批",
    { phase: "before_action", on: "task_create", root: { type: "ask" } },
    undefined,
    undefined,
    true,
  );
  const tools = registry(core, "main", uid(), AbortSignal.timeout(5000));
  const root = await tools.tree_get.call({});
  assert.ok(
    root.children[0].children.some(
      (entry: { title: string }) => entry.title === "建任务前审批",
    ),
  );
  for (const allow of [false, true]) {
    const response = tools.task_create.call({
      title: "测试",
      goal: "测试",
      auto: false,
    });
    const request = core.s
      .all("approval")
      .find((item) => item.status === "pending")!;
    assert.equal(core.s.all("task").length, 0);
    await core.decide(request.id, allow, request.hash, request.revision);
    if (allow) await response;
    else await assert.rejects(response, /未获得/);
  }
  assert.equal(core.s.all("task").length, 1);
});
const definition = {
  name: "网关",
  baseUrl: "https://example.invalid/v1/",
  api: "openai-completions",
  models: ["vendor/test"],
};
test("Pi routes DeepSeek, Go subscription and custom streams to distinct API hosts with independent keys", async (ctx) => {
  const { runtime } = fixture(ctx);
  const custom = runtime.save({ definition, key: "custom-token" });
  runtime.setKey("opencode-go", "go-token");
  runtime.setKey("deepseek", "ds-token");
  const seen: { url: string; authorization: string | null; model: string }[] =
    [];
  const original = globalThis.fetch;
  ctx.after(() => {
    globalThis.fetch = original;
  });
  globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const { model } = await request.json();
    seen.push({
      url: request.url,
      authorization: request.headers.get("authorization"),
      model,
    });
    const chunk = {
      id: "response",
      object: "chat.completion.chunk",
      created: 1,
      model,
      choices: [
        {
          index: 0,
          delta: { role: "assistant", content: "ok" },
          finish_reason: "stop",
        },
      ],
    };
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
      headers: { "Content-Type": "text/event-stream" },
    });
  };
  const go = runtime.catalog
    .getModels("opencode-go")
    .find((model) => model.api === "openai-completions")!;
  const deepseek = runtime.catalog.getModels("deepseek")[0];
  for (const backend of [
    `pi/deepseek/${deepseek.id}`,
    `pi/opencode-go/${go.id}`,
    `pi/${custom.id}/vendor/test`,
  ]) {
    const output = await runtime.run({
      runId: uid(),
      backend,
      input: "hello",
      context: "{}",
      signal: AbortSignal.timeout(5000),
      tools: {},
      permission: async () => false,
      delta: () => {},
    });
    assert.equal(output, "ok");
  }
  assert.deepEqual(seen, [
    {
      url: "https://api.deepseek.com/chat/completions",
      authorization: "Bearer ds-token",
      model: deepseek.id,
    },
    {
      url: `${go.baseUrl}/chat/completions`,
      authorization: "Bearer go-token",
      model: go.id,
    },
    {
      url: "https://example.invalid/v1/chat/completions",
      authorization: "Bearer custom-token",
      model: "vendor/test",
    },
  ]);
  assert.equal(new URL(go.baseUrl).hostname, "opencode.ai");
});
test("custom credentials survive restart and are invalidated on address changes", async (ctx) => {
  const core = fixture(ctx);
  const { runtime } = core;
  assert.equal(core.s.prefs()["agent.default"], "");
  assert.ok(!runtime.installed().includes("local"));
  for (const baseUrl of [
    "http://example.com",
    "https://key@example.org",
    "https://example.org?key=test",
    "invalid",
  ])
    assert.throws(() =>
      runtime.save({ definition: { ...definition, baseUrl } }),
    );
  const { id } = runtime.save({ definition, key: "separate-secret" });
  runtime.save({ id, definition: { ...definition, reasoning: true }, key: "" });
  assert.doesNotMatch(
    JSON.stringify([core.s.get(id), runtime.providers(), core.snapshot()]),
    /separate-secret/,
  );
  const restored = new Suo(core.s.home);
  ctx.after(() => restored.close());
  assert.equal(restored.runtime.key(id), "separate-secret");
  assert.equal(
    restored.runtime.piModel(`pi/${id}/vendor/test`).model.baseUrl,
    "https://example.invalid/v1",
  );
  runtime.save({
    id,
    definition: {
      ...definition,
      baseUrl: "http://localhost:8000/v1",
      models: ["second"],
    },
  });
  assert.equal(runtime.key(id), undefined);
  assert.throws(() => runtime.piModel(`pi/${id}/vendor/test`));
  const file = join(core.s.home, "credentials.json");
  assert.doesNotMatch(readFileSync(file, "utf8"), /separate-secret/);
  runtime.save({ id, definition, key: "replacement-key" });
  assert.equal(runtime.key(id), "replacement-key");
  assert.equal(
    new Credentials(core.s.home).get(id, "https://another.invalid/v1"),
    undefined,
  );
  runtime.save({ id, remove: true });
  assert.doesNotMatch(readFileSync(file, "utf8"), /replacement-key/);
  assert.ok(
    !runtime.availableModels().some((model) => model.startsWith(`pi/${id}/`)),
  );
});
test("local API keys override environment keys until removed and never persist the environment", (ctx) => {
  const core = fixture(ctx);
  const runtime = core.runtime;
  const previous = process.env.OPENCODE_API_KEY;
  process.env.OPENCODE_API_KEY = "from-environment";
  ctx.after(() => {
    if (previous === undefined) delete process.env.OPENCODE_API_KEY;
    else process.env.OPENCODE_API_KEY = previous;
  });
  const source = () =>
    runtime.providers().find((row) => row.id === "opencode-go")!;
  assert.equal(source().keySource, "environment");
  assert.equal(runtime.key("opencode-go"), "from-environment");
  runtime.setKey("opencode-go", "from-web");
  runtime.setKey("deepseek", "second-provider");
  assert.equal(source().hasEnvironmentKey, true);
  assert.equal(source().keySource, "local");
  assert.equal(runtime.key("opencode-go"), "from-web");
  const file = join(core.s.home, "credentials.json");
  if (process.platform !== "win32")
    assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.doesNotMatch(readFileSync(file, "utf8"), /from-environment/);
  runtime.setKey("opencode-go", "");
  assert.equal(runtime.key("opencode-go"), "from-environment");
  assert.equal(source().keySource, "environment");
  const saved = new Credentials(core.s.home);
  assert.equal(saved.get("opencode-go"), undefined);
  assert.equal(saved.get("deepseek"), "second-provider");
});
test("failed credential writes leave live keys and provider definitions intact, malformed files are not echoed", (ctx) => {
  const core = fixture(ctx);
  const { runtime } = core;
  const { id } = runtime.save({ definition, key: "kept" });
  const home = core.s.home;
  const file = join(home, "credentials.json");
  renameSync(file, file + ".before");
  mkdirSync(file);
  assert.throws(
    () =>
      runtime.save({
        id,
        definition: { ...definition, baseUrl: "https://other.invalid" },
        key: "new-key",
      }),
    /无法保存/,
  );
  assert.throws(() => runtime.save({ id, remove: true }), /无法保存/);
  assert.equal(runtime.key(id), "kept");
  assert.equal(
    core.s.need(id).definition.baseUrl,
    "https://example.invalid/v1",
  );
  assert.equal(core.s.need(id).enabled, true);
  assert.ok(!readdirSync(home).some((name) => name.endsWith(".tmp")));
  rmSync(file, { recursive: true });
  const broken = '{"custom":{ "key": unquoted-secret }}';
  writeFileSync(file, broken);
  assert.throws(
    () => new Credentials(home),
    (error: Error) =>
      /无法读取/.test(error.message) &&
      !error.message.includes("unquoted-secret"),
  );
  assert.equal(readFileSync(file, "utf8"), broken);
});
test("the bot root drives routing and context assembly in every conversation", async (ctx) => {
  const core = fixture(ctx);
  const tree = core.tree;
  const other = core.chats.new({});
  assert.deepEqual(
    tree.root().children.map((branch) => branch.id),
    ["safety", "context_assembly", "dispatch", "self_maintenance"],
  );
  const inputs: Record<string, unknown>[] = [];
  core.runtime.run = async (request) => {
    inputs.push(JSON.parse(request.context));
    return "done";
  };
  async function send(text: string) {
    const { messageId } = core.chats.send("main", {
      text,
      clientMessageId: uid(),
    });
    await core.turn(core.s.msg(messageId));
  }
  const toggle = (id: string, enabled: boolean) =>
    action(core, "main", "tree.toggle", {
      id,
      enabled,
      expectedRevision: tree.root().revision,
    });
  await toggle("owner_message", false);
  await send("未匹配");
  assert.equal(inputs.length, 0);
  assert.equal(
    tree.decide("event", "message.received", other.id, {}).route,
    "none",
  );
  await assert.rejects(toggle("base_context", false));
  assert.throws(() => tree.toggle("owner_message", true, 0));
  await toggle("memory", false);
  await toggle("history", false);
  await toggle("topics", false);
  await toggle("tasks", false);
  assert.deepEqual(tree.decide("context", "message", other.id, {}).fields, [
    "chat",
    "now",
    "timezone",
    "quote",
    "files",
  ]);
  tree.save("main", "补充", {
    phase: "context",
    on: "message",
    root: { type: "inject", template: "参考内容" },
  });
  tree.save("main", "显式唤醒", {
    on: "message.received",
    root: { type: "wake" },
  });
  await send("继续");
  assert.equal(inputs.length, 1);
  assert.deepEqual(inputs[0].extra, ["参考内容"]);
  assert.equal(inputs[0].chat, "main");
  for (const key of [
    "memory",
    "history",
    "snapshot",
    "compact",
    "topic",
    "topics",
    "tasks",
    "commitments",
  ])
    assert.ok(!(key in inputs[0]));
});
test("one bot tree serves multiple chats while receipts, cooldowns and deduplication stay local", async (ctx) => {
  const core = fixture(ctx);
  const first = core.chats.new({ title: "A" });
  const second = core.chats.new({ title: "B" });
  const shared = core.tree.save(first.id, "跟进", {
    on: "message.received",
    root: {
      type: "cooldown",
      seconds: 60,
      children: [{ type: "remind", template: "来自 {{event.text}}" }],
    },
  });
  const scoped = core.tree.save(first.id, "本聊天", {
    phase: "context",
    on: "message",
    scope: { conversationId: first.id },
    root: { type: "inject", template: "A 资料" },
  });
  const otherTools = registry(
    core,
    second.id,
    uid(),
    AbortSignal.timeout(3000),
  );
  assert.deepEqual(
    (await otherTools.rule_list.call({})).map((row: { id: string }) => row.id),
    [shared.id],
  );
  await assert.rejects(otherTools.rule_get.call({ id: scoped.id }), /聊天范围/);
  assert.doesNotMatch(
    JSON.stringify(await otherTools.tree_get.call({})),
    /A 资料/,
  );
  assert.equal(
    core.tree.decide("context", "message", first.id, {}).selected.length,
    1,
  );
  assert.equal(
    core.tree.decide("context", "message", second.id, {}).selected.length,
    0,
  );
  for (const chat of [first, second]) {
    const event = { kind: "message.received", id: "same", text: chat.title };
    await core.fire(chat.id, event);
    await core.fire(chat.id, { ...event, id: "another" });
    assert.deepEqual(
      core.s.messages(chat.id).map((row) => row.text),
      [`来自 ${chat.title}`],
    );
    assert.equal(core.s.all("execution", chat.id).length, 1);
  }
  assert.equal(core.s.need(shared.id).hits, 2);
  core.chats.remove(first.id);
  assert.ok(core.s.get(shared.id));
  assert.ok(!core.s.get(scoped.id));
  const third = core.chats.new({});
  await core.fire(third.id, {
    kind: "message.received",
    id: "same",
    text: "C",
  });
  assert.equal(core.s.messages(third.id)[0].text, "来自 C");
  const independent = fixture(ctx);
  assert.equal(independent.tree.visibleRules("main").length, 0);
  core.tree.toggle("owner_message", false, 0);
  assert.equal(
    independent.tree.decide("event", "message.received", "main", {}).route,
    "model",
  );
});
test("permission switches never auto-grant and fresh guard decisions cover pending actions", async (ctx) => {
  const core = fixture(ctx);
  const pending = core.approval("main", "mcp", "处理", {});
  core.tree.toggle("mcp", false, 0);
  assert.throws(() => core.approval("main", "mcp", "处理", {}), /拒绝/);
  await assert.rejects(
    core.decide(pending.id, true, pending.hash, pending.revision),
    /拒绝/,
  );
  await core.decide(pending.id, false, pending.hash, pending.revision);
  core.tree.toggle("native", false, 1);
  assert.throws(() => core.approval("main", "native", "请求", {}));
  core.tree.save("main", "禁止创建", {
    phase: "before_action",
    on: "task_create",
    root: { type: "stop" },
  });
  await action(core, "main", "config", { values: { "learning.mode": "off" } });
  const tools = registry(core, "main", uid(), new AbortController().signal);
  await assert.rejects(
    tools.task_create.call({ title: "demo", goal: "demo" }),
    /阻止/,
  );
  assert.equal(core.s.all("task").length, 0);
});
