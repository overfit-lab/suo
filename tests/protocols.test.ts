import { test } from "node:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import { execFile } from "node:child_process";
import { get } from "node:http";
import assert from "node:assert/strict";
import { createServer } from "../apps/server/app.ts";
import { registry } from "./tools.ts";
import { action } from "../packages/core/commands.ts";
import { uid } from "../packages/storage/index.ts";
import { setup } from "./server.ts";
import { testCore } from "./testCore.ts";
test("Web keys survive a service restart, rotate and delete without exposing values", async (ctx) => {
  const home = mkdtempSync(join(tmpdir(), "suo-api-keys-"));
  let server = await createServer(home);
  ctx.after(async () => {
    await server.app.close();
    rmSync(home, { recursive: true, force: true });
  });
  const listen = async () =>
    (await server.app.listen({ host: "127.0.0.1", port: 0 })) + "/api/v1";
  let url = await listen();
  const restart = async () => {
    await server.app.close();
    server = await createServer(home);
    url = await listen();
  };
  const send = async (path: string, body: object, status = 200) => {
    const response = await fetch(url + path, {
      method: "POST",
      headers: { "x-suo": "1", "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    assert.equal(response.status, status);
    const reply = await response.text();
    assert.doesNotMatch(reply, /private-token/);
    return JSON.parse(reply);
  };
  await send("/search-keys", {
    provider: "brave",
    key: "private-token-search",
  });
  await send("/search-keys", { provider: "custom", key: "bad" }, 422);
  await send("/keys", { provider: "opencode-go", key: "private-token-1" });
  const { id } = await send("/providers", {
    definition: {
      name: "Custom",
      api: "openai-completions",
      models: ["test"],
      baseUrl: "https://example.invalid/v1",
    },
    key: "private-token-custom",
  });
  await restart();
  assert.equal(server.core.search.key("brave"), "private-token-search");
  assert.equal(server.core.runtime.key(id), "private-token-custom");
  assert.equal(server.core.runtime.key("opencode-go"), "private-token-1");
  for (const path of ["/providers", "/shell", "/models"]) {
    const text = await (await fetch(url + path)).text();
    assert.doesNotMatch(text, /private-token/);
    if (path === "/providers")
      assert.equal(
        JSON.parse(text).find((p: { id: string }) => p.id === "opencode-go")
          .keySource,
        "local",
      );
  }
  await send("/keys", { provider: "opencode-go" }, 422);
  assert.equal(server.core.runtime.key("opencode-go"), "private-token-1");
  await send("/keys", { provider: "opencode-go", key: "private-token-2" });
  await send("/keys", { provider: id, key: "" });
  await restart();
  assert.equal(server.core.runtime.key("opencode-go"), "private-token-2");
  assert.equal(server.core.runtime.key(id), undefined);
  await send("/keys", { provider: "opencode-go", key: "" });
  await restart();
  assert.notEqual(server.core.runtime.key("opencode-go"), "private-token-2");
});
test("discovery updates Web, CLI and assistant tools together", async (ctx) => {
  const { core, home, cliToken, url } = await setup(ctx);
  const before = process.env.PATH;
  ctx.after(() => {
    process.env.PATH = before;
  });
  process.env.PATH = home + ":" + before;
  const name = "suo-example-acp";
  const headers = { authorization: `Bearer ${cliToken}`, "X-Suo": "1" };
  writeFileSync(join(home, name), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  const cli = await promisify(execFile)(
    process.execPath,
    ["apps/cli/index.ts", "/agent list"],
    { env: { ...process.env, SUO_HOME: home }, timeout: 15000 },
  );
  assert.ok(cli.stdout.includes(name));
  const snapshot = await (await fetch(url + "/shell", { headers })).json();
  assert.ok(snapshot.backends.includes(name));
  assert.ok(snapshot.workerBackends.includes(name));
  const list = registry(
    core,
    "main",
    uid(),
    new AbortController().signal,
  ).agent_list;
  assert.ok((await list.call({})).includes(name));
  rmSync(join(home, name));
  const refresh = await fetch(url + "/assistants/refresh", {
    method: "POST",
    headers,
  });
  assert.ok(refresh.ok);
  assert.ok(!(await list.call({})).includes(name));
});
test("loopback Web accepts direct access and rejects foreign origins, hosts and unmarked writes", async (ctx) => {
  const { url } = await setup(ctx);
  const res = await fetch(url + "/shell");
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("set-cookie"), null);
  const origin = new URL(url).origin;
  const foreign: Record<string, string>[] = [
    { origin: "https://example.invalid" },
    { origin: "null" },
    { origin: "http://127.0.0.1:1" },
    { "sec-fetch-site": "cross-site" },
    { "sec-fetch-site": "same-site" },
  ];
  for (const headers of foreign) {
    assert.equal((await fetch(url + "/shell", { headers })).status, 403);
  }
  for (const host of ["localhost", "example.invalid", "127.0.0.1:1"]) {
    const status = await new Promise<number | undefined>((resolve, reject) => {
      get(url + "/shell", { headers: { host } }, (response) => {
        response.resume();
        resolve(response.statusCode);
      }).on("error", reject);
    });
    assert.equal(status, 403);
  }
  const send = (path: string, headers: Record<string, string> = {}) =>
    fetch(url + path, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: "{}",
    });
  assert.equal((await send("/conversations", { origin })).status, 403);
  assert.equal(
    (await send("/conversations", { origin, "x-suo": "1" })).status,
    201,
  );
  assert.equal(
    (
      await send("/conversations", {
        origin: "https://example.invalid",
        "x-suo": "1",
      })
    ).status,
    403,
  );
  for (const path of ["/shutdown", "/bridge"])
    assert.equal((await send(path, { "x-suo": "1" })).status, 403);
  for (const path of ["/login", "/ticket"])
    assert.equal((await send(path, { "x-suo": "1" })).status, 404);
  assert.equal(
    (
      await fetch(url + "/shell", {
        headers: { authorization: "Bearer stale" },
      })
    ).status,
    401,
  );
});
test("direct Web, persistent CLI and SSE replay share a server", async (ctx) => {
  const { core, url, home } = await setup(ctx);
  core.runtime.run = async (request) => request.input;
  const cursor = core.s.cursor();
  const cli = await promisify(execFile)(
    process.execPath,
    ["apps/cli/index.ts", "待办 CLI验收"],
    { env: { ...process.env, SUO_HOME: home }, timeout: 15000 },
  );
  assert.match(cli.stdout, /CLI验收/);
  const stream = await fetch(url + "/events?cursor=" + cursor);
  const reader = stream.body!.getReader();
  const { value } = await reader.read();
  assert.match(new TextDecoder().decode(value), /event: changes/);
  await reader.cancel();
  const data: any = await (
    await fetch(url + "/conversations/main/messages")
  ).json();
  assert.equal(data.messages[0].source, "cli");
});
test("message requests acknowledge with the stored message before processing", async (ctx) => {
  const { core, url } = await setup(ctx);
  const gate = Promise.withResolvers<void>();
  ctx.after(() => gate.resolve());
  core.runtime.run = async () => {
    await gate.promise;
    return "回复";
  };
  const clientMessageId = uid();
  const request = () =>
    fetch(url + "/conversations/main/messages", {
      method: "POST",
      headers: { "x-suo": "1", "content-type": "application/json" },
      body: JSON.stringify({ text: "先显示出来", clientMessageId }),
    });
  const response = await request();
  assert.equal(response.status, 202);
  const receipt = await response.json();
  assert.equal(receipt.messageId, receipt.message.id);
  assert.equal(receipt.message.text, "先显示出来");
  assert.equal(receipt.delivery, "running");
  assert.equal(receipt.message.status, "running");
  assert.equal(receipt.message.meta.clientMessageId, clientMessageId);
  const repeated = await (await request()).json();
  assert.equal(repeated.messageId, receipt.messageId);
  assert.equal(core.s.messages("main").length, 1);
  gate.resolve();
});
test(
  "ACP sessions use the real Suo MCP bridge with per-role tools",
  { timeout: 25000 },
  async (ctx) => {
    const { core: base } = await setup(ctx);
    const core = testCore(base);
    core.runtime.adapters.fixture = [
      process.execPath,
      resolve("tests/acp.mjs"),
    ];
    for (const worker of [undefined, core.task("main", "worker")]) {
      const runId = uid(),
        signal = AbortSignal.timeout(10000);
      const text = await core.runtime.run({
        runId,
        signal,
        backend: "fixture",
        context: {},
        tools: registry(core, "main", runId, signal, {
          worker,
          backend: "fixture",
        }),
        allowWeb: !worker,

        input: "test",
        permission: async () => false,
        delta: () => {},
      });
      assert.equal(text, worker ? "main worker" : "main author");
      assert.equal(core.runtime.bridges.size, 0);
      assert.equal(core.s.all("ruleVersion").length, 2);
    }
    const [rule] = core.s.all("rule");
    const preview = await action(core, "main", "rule.test", { id: rule.id });
    assert.equal(preview.plan[0].text, "终稿");
    assert.equal(core.s.all("inbox").length, 0);
    assert.equal(core.s.messages("main").length, 0);
    await action(core, "main", "rule.rollback", { id: rule.id, version: 1 });
    await core.fire("main", { kind: "demo.acp", id: uid() });
    assert.equal(core.s.all("inbox")[0].body, "初稿");
    assert.equal(core.s.messages("main").length, 0);
  },
);
test("ACP applies session modes independently of model configuration", async (ctx) => {
  const { core } = await setup(ctx);
  core.runtime.adapters.fixture = [
    process.execPath,
    resolve("tests/acp.mjs"),
    "--session-modes",
  ];
  const controls = await core.runtime.options("fixture");
  assert.equal(controls.model?.options[1].value, "pro");
  assert.equal(controls.permission?.currentValue, "auto");
  assert.ok(
    controls.permission?.options.some((option) => option.value === "plan"),
  );
  const signal = AbortSignal.timeout(10000);
  const request = {
    runId: uid(),
    signal,
    backend: "fixture",
    context: {},
    input: "test",
    tools: registry(core, "main", uid(), signal, {
      readOnly: true,
      backend: "fixture",
    }),
    permission: async () => false,
    delta: () => {},
  };
  assert.equal(
    await core.runtime.run({
      ...request,
      selection: { model: "pro", permission: "plan" },
    }),
    "pro low read-only restricted",
  );
  assert.equal(core.runtime.bridges.size, 0);
});
test("ACP rejects stale choices before the first prompt", async (ctx) => {
  const { core } = await setup(ctx);
  core.runtime.adapters.fixture = [process.execPath, resolve("tests/acp.mjs")];
  const signal = AbortSignal.timeout(10000);
  await assert.rejects(
    core.runtime.run({
      runId: uid(),
      signal,
      backend: "fixture",
      context: {},
      input: "test",
      tools: registry(core, "main", uid(), signal),
      permission: async () => false,
      delta: () => {},

      selection: { model: "light", effort: "high" },
    }),
    /unavailable/,
  );
  assert.equal(core.s.all("rule").length, 0);
  assert.equal(core.runtime.bridges.size, 0);
});

test("ACP negotiates append mode and keeps turn data out of the system prompt", async (ctx) => {
  const { core } = await setup(ctx);
  for (const supported of [false, true]) {
    const signal = AbortSignal.timeout(15000);
    const runId = uid();
    const backend = "fixture";
    core.runtime.adapters[backend] = [
      process.execPath,
      resolve("tests/acp.mjs"),
      "--prompt",
      ...(supported ? ["--system"] : []),
    ];
    const res = JSON.parse(
      await core.runtime.run({
        backend,
        runId,
        signal,
        selection: { permission: "full" },
        tools: registry(core, "main", runId, signal, {
          backend,
          readOnly: true,
        }),
        context: {
          identity: {
            name: "北斗助手",
            style: "清楚",
            owner: "小朱",
            language: "中文",
            soul: "",
            user: undefined,
          },
          memory: ["临时资料784"],
        },
        input: "请求486",
        delta: () => {},
        permission: async () => false,
      }),
    );
    const prompt = res.prompt[0].text;
    assert.doesNotMatch(
      JSON.stringify([res.systemPrompt, prompt]),
      /当前权限|Full Access|系统审批/,
    );
    assert.match(prompt, /临时资料784/);
    assert.ok(prompt.endsWith("请求486"));
    if (supported) {
      assert.equal(res.systemPrompt?.mode, "append");
      const system = res.systemPrompt.content[0].text;
      assert.match(system, /北斗助手/);
      assert.doesNotMatch(system, /临时资料784|请求486/);
      assert.doesNotMatch(prompt, /北斗助手/);
    } else {
      assert.equal(res.systemPrompt, undefined);
      assert.match(prompt, /北斗助手/);
    }
  }
});

test(
  "the chat feed shows public ACP plan and file progress, excluding native payloads and duplicate bridge events",
  { timeout: 25000 },
  async (ctx) => {
    const { core, url } = await setup(ctx);
    core.runtime.adapters.fixture = [
      process.execPath,
      resolve("tests/acp.mjs"),
      "--progress",
    ];
    core.s.patch("main", { backend: "fixture" });
    const { messageId } = core.conversations.send("main", {
      text: "继续",
      clientMessageId: uid(),
    });
    await core.turn(core.s.msg(messageId));
    const feed = await (
      await fetch(url + "/conversations/main/messages")
    ).json();
    const turn = feed.messages.at(-1).activity;
    assert.deepEqual(turn.plan, [
      { text: "核对项目文档", status: "completed" },
    ]);
    const native = turn.steps.filter(
      (item: { native: boolean }) => item.native,
    );
    assert.equal(native.length, 1);
    assert.equal(native[0].subject, "report.md");
    assert.equal(native[0].status, "completed");
    assert.equal(
      turn.steps.filter(
        (item: { title: string }) => item.title === "status_get",
      ).length,
      1,
    );
    assert.doesNotMatch(JSON.stringify(feed), /private/);
  },
);
