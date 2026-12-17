import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { setup } from "./server.ts";

const entry = "apps/cli/index.ts";
async function cli(home: string, ...args: string[]) {
  const { stdout } = await promisify(execFile)(
    process.execPath,
    [entry, ...args],
    {
      env: { ...process.env, SUO_HOME: home, SUO_PORT: "0" },
      timeout: 10000,
    },
  );
  return stdout;
}

test("help explains service controls and arguments while the service stays offline", async (ctx) => {
  const home = mkdtempSync(join(tmpdir(), "suo-help-"));
  ctx.after(() => rmSync(home, { recursive: true, force: true }));
  const help = await cli(home, "--help");
  assert.match(help, /npm start.*Ctrl\+C/);
  assert.match(help, /npm stop.*停止空闲服务/);
  assert.match(help, /npm run suo -- server stop/);
  assert.match(help, /npm run suo -- web/);
  assert.match(help, /\/task show <任务>/);
  assert.match(help, /\/stop.*回复/);
  assert.match(help, /\/exit.*交互/);
  assert.doesNotMatch(help, /\/chat new/);
  for (const args of [
    ["-h"],
    ["/help"],
    ["server", "--help"],
    ["server", "stop", "-h"],
    ["web", "--help"],
  ]) {
    assert.equal(await cli(home, ...args), help);
  }
  assert.deepEqual(readdirSync(home), []);
});

test(
  "interactive help stays in the CLI and preserves ordinary chat about flags",
  { timeout: 20000 },
  async (ctx) => {
    const { app, home, core } = await setup(ctx);
    let connections = 0;
    app.server.on("connection", () => connections++);
    const expected = await cli(home, "--help");
    assert.equal(connections, 0);
    const client = spawn(process.execPath, [entry], {
      env: { ...process.env, SUO_HOME: home },
    });
    ctx.after(() => {
      if (client.exitCode === null) client.kill();
    });
    let output = "";
    client.stdout.setEncoding("utf8").on("data", (chunk) => {
      output += chunk;
    });
    const inputs = ["/help", "-h", "--help", "/exit"];
    client.stderr.setEncoding("utf8").on("data", (chunk) => {
      if (inputs.length && chunk.includes("> "))
        client.stdin.write(inputs.shift() + "\n");
    });
    const [code] = await once(client, "close");
    assert.equal(code, 0);
    assert.equal(output, expected.repeat(3));
    assert.deepEqual(core.s.messages("main"), []);
    core.runtime.run = async (req) => req.input;
    for (const prompt of ["请解释 git --help", "--help 是什么意思？"]) {
      assert.equal((await cli(home, prompt)).trim(), prompt);
    }
    assert.equal((await cli(home, "//help")).trim(), "/help");
  },
);

test("Web help explains chat management and lists commands available in the current chat", async (ctx) => {
  const { url } = await setup(ctx);
  const response = await fetch(url + "/commands", {
    method: "POST",
    headers: { "x-suo": "1", "content-type": "application/json" },
    body: JSON.stringify({ text: "/help" }),
  });
  assert.equal(response.status, 200);
  const { text } = (await response.json()) as { text: string };
  assert.match(text, /\/chat rename <聊天> <新标题>/);
  assert.match(text, /\/topic move <消息编号> <话题>/);
  assert.doesNotMatch(text, /\/exit|npm stop/);
});

test(
  "interactive CLI supplies a path, binds the project and continues the original request",
  { timeout: 15000 },
  async (ctx) => {
    const { core, home } = await setup(ctx);
    const directory = mkdtempSync(join(tmpdir(), "suo-cli-"));
    writeFileSync(join(directory, "sample.md"), "完整的测试结果");
    core.runtime.run = async ({ tools }) => {
      await tools.workspace_request.call({ reason: "查阅资料" });
      return (await tools.read.call({ path: "sample.md" })).text;
    };
    const client = spawn(process.execPath, [entry], {
      env: { ...process.env, SUO_HOME: home },
    });
    ctx.after(() => {
      if (client.exitCode === null) client.kill();
      rmSync(directory, { recursive: true, force: true });
    });
    let output = "",
      log = "";
    let step = 0;
    const prompts = ["> ", "留空拒绝", "允许并绑定项目", "> "];
    const answers = ["扫描文案", directory, "b", "/exit"];
    client.stdout.setEncoding("utf8").on("data", (chunk) => {
      output += chunk;
    });
    client.stderr.setEncoding("utf8").on("data", (chunk) => {
      log += chunk;
      if (chunk.includes(prompts[step]))
        client.stdin.write(answers[step++] + "\n");
    });
    const [code] = await once(client, "close");
    assert.equal(code, 0, log);
    assert.match(log, /查阅资料/);
    assert.match(log, /仅本次允许/);
    assert.match(output, /完整的测试结果/);
    assert.equal(
      core.s.need(core.s.need("main").projectId).directory,
      directory,
    );
  },
);
