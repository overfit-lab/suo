import { test } from "node:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import { execFile } from "node:child_process";
import { get } from "node:http";
import assert from "node:assert/strict";
import { createServer } from "../apps/server/app.ts";
import { registry } from "../packages/tools/index.ts";
import { action } from "../packages/core/commands.ts";
import { uid } from "../packages/storage/index.ts";
import { setup } from "./server.ts";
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
  for (const path of ["/providers", "/bootstrap", "/models"]) {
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
  const snapshot = await (await fetch(url + "/bootstrap", { headers })).json();
  assert.ok(snapshot.backends.includes(name));
  assert.ok(!snapshot.workerBackends.includes(name));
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
  const res = await fetch(url + "/bootstrap");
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
    assert.equal((await fetch(url + "/bootstrap", { headers })).status, 403);
  }
  for (const host of ["localhost", "example.invalid", "127.0.0.1:1"]) {
    const status = await new Promise<number | undefined>((resolve, reject) => {
      get(url + "/bootstrap", { headers: { host } }, (response) => {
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
      await fetch(url + "/bootstrap", {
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
test(
  "ACP sessions use the real Suo MCP bridge with per-role tools",
  { timeout: 25000 },
  async (ctx) => {
    const { core } = await setup(ctx);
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
        context: "{}",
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
    assert.equal(core.s.messages("main").length, 0);
    await action(core, "main", "rule.rollback", { id: rule.id, version: 1 });
    await core.fire("main", { kind: "demo.acp", id: uid() });
    assert.equal(core.s.messages("main").at(-1)?.text, "初稿");
  },
);
test("legacy ACP advertises and applies model and mode independently", async (ctx) => {
  const { core } = await setup(ctx);
  core.runtime.adapters.legacy = [
    process.execPath,
    resolve("tests/acp.mjs"),
    "--legacy",
  ];
  const controls = await core.runtime.options("legacy");
  assert.equal(controls.model?.options[1].value, "pro");
  assert.equal(controls.effort, undefined);
  const signal = AbortSignal.timeout(10000);
  const request = {
    runId: uid(),
    signal,
    backend: "legacy",
    context: "",
    input: "test",
    tools: registry(core, "main", uid(), signal, {
      readOnly: true,
      backend: "legacy",
    }),
    permission: async () => false,
    delta: () => {},
  };
  assert.equal(
    await core.runtime.run({
      ...request,
      selection: { model: "pro", permission: "read-only" },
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
      context: "",
      input: "test",
      tools: registry(core, "main", uid(), signal),
      permission: async () => false,
      delta: () => {},

      selection: { model: "light", effort: "high" },
    }),
    /不可用/,
  );
  assert.equal(core.s.all("rule").length, 0);
  assert.equal(core.runtime.bridges.size, 0);
});
