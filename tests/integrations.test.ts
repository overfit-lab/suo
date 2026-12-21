import { existsSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { idle } from "./fixture.ts";
import { test } from "node:test";
import { resolve } from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import assert from "node:assert/strict";
import { registry } from "../packages/tools/index.ts";
import { action } from "../packages/core/commands.ts";
import { uid } from "../packages/storage/index.ts";
import { setup } from "./server.ts";
test("external stdio MCP requires user approval and rechecks access", async (ctx) => {
  const { core } = await setup(ctx);
  const row = core.mcp.add("sample", {
    transport: "stdio",
    command: process.execPath,
    args: [resolve("tests/mcp.mjs")],
  });
  const { tools } = await core.mcp.discover(row.id);
  const name = tools[0].name;
  await action(core, "main", "mcp.authorize", { id: row.id, allowed: [name] });
  const tool = registry(core, "main", uid(), new AbortController().signal)[
    name
  ];
  assert.doesNotMatch(tool.description, /JSON Schema/);
  assert.deepEqual(tool.parameters.properties, {
    value: { type: "string" },
  });
  await assert.rejects(tool.call({ value: 3 }));
  assert.equal(core.s.all("approval").length, 0);
  const approval = core.s.need(
    (await tool.call({ value: "/chat new sample" })).id,
  );
  assert.equal(approval.status, "pending");
  const operationStatus = (id: string) =>
    core.s.all("operation", "main").find((item) => item.approval === id)
      ?.status;
  assert.equal(operationStatus(approval.id), "waiting_approval");
  await core.decide(approval.id, true, approval.hash, approval.revision);
  assert.equal(operationStatus(approval.id), "completed");
  assert.match(core.s.messages("main").at(-1)!.text, /chat new sample/);
  assert.equal(core.s.all("chat").length, 1);
  const expiring = core.s.need(
    (await tool.call({ value: "expiry" })).id,
  );
  await core.poll(expiring.expires + 1);
  assert.equal(operationStatus(expiring.id), "expired");
  await assert.rejects(
    core.decide(expiring.id, true, expiring.hash, expiring.revision),
  );
  const pending = core.s.need(
    (await tool.call({ value: "no" })).id,
  );
  await action(core, "main", "mcp.disable", { id: row.id });
  await assert.rejects(
    core.decide(pending.id, true, pending.hash, pending.revision),
  );
});
const item = {
  id: "msg_test",
  type: "message",
  role: "assistant",
  status: "completed",
  content: [{ type: "output_text", text: "已收到", annotations: [] }],
};
const response = {
  id: "resp_test",
  status: "completed",
  output: [item],
  usage: { input_tokens: 4, output_tokens: 3, total_tokens: 7 },
};
const completed = [
  { type: "response.created", response },
  {
    type: "response.output_item.added",
    item: { ...item, content: [] },
  },
  {
    type: "response.content_part.added",
    part: { type: "output_text", text: "" },
  },
  { type: "response.output_text.delta", delta: "已收到" },
  { type: "response.output_item.done", item },
  { type: "response.completed", response },
];
function sse<T extends { type: string }>(events: T[]) {
  return new Response(
    events
      .map(
        (event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`,
      )
      .join(""),
    { headers: { "Content-Type": "text/event-stream" } },
  );
}

function toolCall(
  index: number,
  name: string,
  args: string,
  usage = response.usage,
) {
  const call = {
    id: "fc_" + index,
    call_id: "call_" + index,
    type: "function_call",
    name,
    status: "completed",
    arguments: args,
  };
  const toolResponse = {
    ...response,
    usage,
    id: "resp_" + index,
    output: [call],
  };
  return sse([
    { type: "response.created", response: toolResponse },
    { type: "response.output_item.added", item: { ...call, arguments: "" } },
    { type: "response.function_call_arguments.delta", delta: args },
    { type: "response.output_item.done", item: call },
    { type: "response.completed", response: toolResponse },
  ]);
}

test("Pi keeps tool declarations stable while enforcing a new read-only directory", async (ctx) => {
  const { core, home } = await setup(ctx);
  const original = globalThis.fetch;
  const directory = mkdtempSync(resolve(tmpdir(), "suo-pi-"));
  writeFileSync(resolve(directory, "prompt.ts"), "test-content-788");
  ctx.after(() => {
    globalThis.fetch = original;
    rmSync(directory, { recursive: true, force: true });
  });
  core.runtime.setKey("openai", "fixture");
  const requests: { tools: { name: string }[]; input: string }[] = [];
  globalThis.fetch = async (_, init) => {
    const req = JSON.parse(String(init?.body));
    requests.push({
      tools: req.tools,
      input: JSON.stringify(req.input),
    });
    if (requests.length === 1)
      return toolCall(
        1,
        "workspace_request",
        JSON.stringify({ directory, reason: "扫描提示词" }),
      );
    if (requests.length === 2)
      return toolCall(
        2,
        "write",
        JSON.stringify({ path: "blocked", content: "x" }),
      );
    if (requests.length === 3)
      return toolCall(3, "read", JSON.stringify({ path: "prompt.ts" }));
    return sse(completed);
  };
  const runId = uid();
  const signal = AbortSignal.timeout(12000);
  const output = core.runtime.run({
    runId,
    backend: "pi/openai/gpt-4.1",
    input: "扫描提示词",
    context: {},
    tools: registry(core, "main", runId, signal),
    signal,
    delta: () => {},
    permission: async () => false,
  });
  for (
    let i = 0;
    i < 500 && !core.s.byStatus("approval", "pending").length;
    i++
  )
    await sleep(10);
  const [a] = core.s.byStatus("approval", "pending");
  assert.ok(a);
  await core.decide(a.id, true, a.hash, a.revision);
  assert.equal(await output, "已收到");
  assert.equal(requests.length, 4);
  assert.ok(requests[0].tools.some((tool) => tool.name === "write"));
  for (const request of requests.slice(1))
    assert.deepEqual(request.tools, requests[0].tools);
  assert.match(requests[2].input, /currently unavailable/);
  assert.equal(existsSync(resolve(home, "workspace", "blocked")), false);
  assert.equal(existsSync(resolve(directory, "blocked")), false);
  assert.match(requests[3].input, /test-content-788/);
});

test("a long conversation delivers the final answer after repeated tool calls and large cumulative token usage", async (ctx) => {
  const { core } = await setup(ctx);
  core.runtime.setKey("openai", "fixture");
  core.s.patch("main", { backend: "pi/openai/gpt-4.1" });
  const original = globalThis.fetch;
  ctx.after(() => {
    globalThis.fetch = original;
  });
  let turns = 0;
  const usage = {
    input_tokens: 18000,
    input_tokens_details: { cached_tokens: 10000 },
    output_tokens: 50,
    total_tokens: 18050,
  };
  globalThis.fetch = async () => {
    turns++;
    return turns <= 36
      ? toolCall(turns, "time_get", "{}", usage)
      : sse(completed);
  };
  const { messageId } = core.chats.send("main", {
    text: "查好后汇报",
    clientMessageId: uid(),
  });
  await core.turn(core.s.msg(messageId));
  const answer = core.s.messages("main").at(-1)!;
  assert.equal(answer.text, "已收到");
  assert.equal(answer.role, "assistant");
  const [receipt] = core.s.all("usage");
  assert.equal(receipt.requests, 37);
  assert.equal(receipt.tools, 36);
  assert.equal(receipt.input, 36 * 8000 + 4);
  assert.equal(receipt.cacheRead, 36 * 10000);
  assert.equal(core.s.byStatus("operation", "completed").length, 36);
});

test("Pi appends steering to the running conversation and accounts for both requests", async (ctx) => {
  const { core } = await setup(ctx);
  core.runtime.setKey("openai", "fixture");
  core.s.patch("main", { backend: "pi/openai/gpt-4.1" });
  const original = globalThis.fetch;
  ctx.after(() => {
    globalThis.fetch = original;
  });
  const inputs: string[] = [];
  let delivery = "";
  globalThis.fetch = async (_, init) => {
    inputs.push(JSON.stringify(JSON.parse(String(init?.body)).input));
    if (inputs.length === 1)
      delivery = core.submit(
        "main",
        { text: "请改用表格", clientMessageId: uid(), mode: "steer" },
        "web",
      ).delivery;
    return sse(completed);
  };
  core.submit("main", { text: "整理资料", clientMessageId: uid() }, "web");
  await idle(core);
  assert.equal(delivery, "steering");
  assert.equal(inputs.length, 2);
  assert.match(inputs[1], /请改用表格/);
  assert.equal(core.s.all("run").length, 1);
  const usage = core.s.all("usage")[0];
  assert.equal(usage.requests, 2);
  assert.equal(usage.output, 6);
});
test("Pi discovers tools, executes code and edits a rule through streamed tool calls", async (ctx) => {
  const { core } = await setup(ctx);
  const original = globalThis.fetch;
  ctx.after(() => {
    globalThis.fetch = original;
  });
  core.runtime.setKey("openai", "fixture");
  const deltas: string[] = [];
  let requests = 0;
  assert.equal(
    (await core.runtime.options("pi/openai/gpt-4.1")).effort,
    undefined,
  );
  assert.ok(
    (await core.runtime.options("pi/openai/gpt-5")).effort?.options.some(
      (option) => option.value === "high",
    ),
  );
  const efforts: string[] = [];
  globalThis.fetch = async (_, init) => {
    const request = JSON.parse(String(init?.body));
    efforts.push(request.reasoning?.effort);
    const names = request.tools.map((t: { name: string }) => t.name);
    assert.ok(names.includes("tool_search") && names.includes("codemode"));
    assert.equal(names.includes("commitment_set"), requests > 0);
    assert.equal(names.includes("skill_list"), requests >= 1);
    if (requests === 3)
      assert.match(JSON.stringify(request.input), /code-confirmed/);
    requests++;
    const [prior] = core.s.all("rule");
    const call = {
      name: "tree_evolve",
      arguments: JSON.stringify({
        title: "Pi 规则",
        definition: {
          on: "demo.pi",
          root: { type: "message", template: "版本 " + (requests - 3) },
        },
        ...(prior ? { id: prior.id, revision: prior.revision } : {}),
      }),
    };
    if (requests === 1) {
      call.name = "tool_search";
      call.arguments = JSON.stringify({
        query: "commitment_set,tree_evolve,skill_list",
      });
    }
    if (requests === 2) {
      call.name = "commitment_set";
      call.arguments = JSON.stringify({ title: "discovered" });
    }
    if (requests === 3) {
      call.name = "codemode";
      call.arguments = JSON.stringify({
        code: "await tools.tool_search({query:'skill_list'});return (await tools.status_get()).chat === 'main' ? 'code-confirmed' : false",
      });
    }
    return requests <= 5
      ? toolCall(requests, call.name, call.arguments)
      : sse(completed);
  };
  const signal = AbortSignal.timeout(10000);
  const text = await core.runtime.run({
    runId: uid(),
    backend: "pi/openai/gpt-5",
    selection: { effort: "high" },
    input: "hello",
    context: {},
    tools: registry(core, "main", uid(), signal),
    signal,
    delta: (text) => deltas.push(text),
    permission: async () => false,
  });
  assert.equal(text, "已收到");
  assert.deepEqual(deltas, ["已收到"]);
  assert.equal(requests, 6);
  assert.equal(core.s.all("commitment")[0].title, "discovered");
  assert.deepEqual(efforts, Array(6).fill("high"));
  assert.equal(core.s.all("rule").length, 1);
  assert.equal(core.s.all("rule")[0].version, 2);
  await core.fire("main", { kind: "demo.pi", id: uid() });
  assert.equal(core.s.messages("main").at(-1)?.text, "版本 2");
});
test(
  "ACP web routes control both native session settings and MCP capabilities",
  { timeout: 40000 },
  async (ctx) => {
    const { core } = await setup(ctx);
    for (const backend of ["codex", "claude"]) {
      core.runtime.adapters[backend] = [
        process.execPath,
        resolve("tests/acp.mjs"),
        "--tools",
      ];
      const values = {
        [`web.${backend}.search`]: backend === "codex" ? "suo" : "off",
        [`web.${backend}.browser`]: "suo",
      };
      await action(core, "main", "config", { values });
      const runId = uid();
      const signal = AbortSignal.timeout(15000);
      const reply = await core.runtime.run({
        runId,
        signal,
        backend,
        context: {},
        tools: registry(core, "main", runId, signal, { backend }),
        input: "test",
        permission: async () => false,
        delta: () => {},
      });
      const { names, config, disabledTools } = JSON.parse(reply);
      assert.ok(
        names.includes("suo_browser") && names.includes("suo_web_fetch"),
      );
      assert.equal(names.includes("suo_web_search"), backend === "codex");
      assert.equal(names.includes("suo_codemode"), false);
      if (backend === "codex") assert.equal(config.web_search, "disabled");
      else assert.deepEqual(disabledTools, ["WebSearch", "WebFetch"]);
    }
  },
);
test(
  "Interactive CLI can approve a tool without leaving the pending conversation",
  { timeout: 20000 },
  async (ctx) => {
    const { core, home } = await setup(ctx);
    core.tree.save("main", "确认写入", {
      phase: "before_action",
      on: "artifact_create",
      root: { type: "ask" },
    });
    core.runtime.run = async (req) => {
      await req.tools.artifact_create.call({
        title: "approval.txt",
        content: "approved by cli",
      });
      return "execution finished";
    };
    const client = spawn(process.execPath, ["apps/cli/index.ts"], {
      env: { ...process.env, SUO_HOME: home },
    });
    ctx.after(() => {
      if (client.exitCode === null) client.kill();
    });
    let log = "",
      reply = "";
    let sent = false,
      opened = false,
      approved = false;
    client.stderr.on("data", (chunk) => {
      log += chunk;
      if (!sent && log.includes("> ")) {
        sent = true;
        client.stdin.write("create my document\n");
      }
      const approval = log.match(/\/approve [\w-]+/);
      if (!opened && approval) {
        opened = true;
        client.stdin.write(approval[0] + "\n");
      }
      if (!approved && log.includes("[y/N]")) {
        approved = true;
        client.stdin.write("y\n");
      }
    });
    client.stdout.on("data", (chunk) => {
      reply += chunk;
      if (reply.includes("execution finished")) client.stdin.write("/exit\n");
    });
    await once(client, "exit");
    assert.match(log, /approval.txt/);
    assert.match(reply, /execution finished/);
    assert.equal(core.s.all("file").length, 1);
    assert.equal(core.s.all("approval")[0].status, "approved");
  },
);

test(
  "ACP bridge lists primary tools first and discovers deferred tools through tool_search",
  { timeout: 20000 },
  async (ctx) => {
    const { core, url } = await setup(ctx);
    const token = uid();
    const tools = registry(core, "main", uid(), AbortSignal.timeout(10000), {
      backend: "codex",
    });
    core.runtime.bridges.set(token, tools);
    const rpc = async (body: object) => {
      const response = await fetch(`${url}/bridge`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(body),
      });
      assert.equal(response.status, 200);
      return (await response.json()) as any;
    };
    const names = async () =>
      (await rpc({ op: "list" })).tools.map((tool: any) => tool.name);
    const before = await names();
    assert.ok(before.includes("tool_search"));
    assert.ok(before.includes("read"));
    assert.ok(!before.includes("tree_evolve"));
    assert.ok(!before.includes("schedule_list"));
    const found = await rpc({
      op: "call",
      name: "tool_search",
      args: { query: "tree_evolve,schedule_list" },
    });
    const discovered = found.items.map((item: any) => item.name);
    assert.ok(discovered.includes("suo_tree_evolve"));
    assert.ok(discovered.includes("suo_schedule_list"));
    const after = await names();
    assert.ok(after.includes("tree_evolve"));
    assert.ok(after.includes("schedule_list"));
  },
);
