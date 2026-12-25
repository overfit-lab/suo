import assert from "node:assert/strict";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test, { type TestContext } from "node:test";
import { localHost } from "../packages/host/local.ts";
import { workspaceShell } from "../packages/host/sandbox.ts";
import { shellIntent } from "../packages/policy/engine.ts";
import { uid } from "../packages/storage/index.ts";
import { fixture } from "./fixture.ts";
import { registry } from "./tools.ts";

const windows = process.platform === "win32";
const shell = windows ? "powershell" : "bash";
const sandboxAvailable =
  process.platform === "linux" && existsSync("/usr/bin/bwrap");

function mode(ctx: TestContext, value: string) {
  const previous = process.env.SUO_LOCAL_EXECUTION;
  process.env.SUO_LOCAL_EXECUTION = value;
  ctx.after(() => {
    if (previous === undefined) delete process.env.SUO_LOCAL_EXECUTION;
    else process.env.SUO_LOCAL_EXECUTION = previous;
  });
}

test("native paths support spaces, nested writes and protected roots", async (ctx) => {
  const directory = mkdtempSync(join(tmpdir(), "suo native 路径 "));
  ctx.after(() => rmSync(directory, { recursive: true, force: true }));
  const { directory: root } = await localHost.inspect(directory);
  const path = join("folder", "file.txt");
  await localHost.writeText(root, path, "hello");
  assert.equal((await localHost.readText(root, path)).content, "hello");
  await assert.rejects(localHost.writeText(root, join("..", "outside"), "no"));
  await assert.rejects(localHost.readText(root, join("folder", ".env")));
  await assert.rejects(localHost.inspect("relative"));
});

test("PowerShell uses conservative permissions and SSH keeps POSIX semantics", () => {
  assert.equal(workspaceShell(true, "win32"), "bash");
  assert.equal(workspaceShell(false, "darwin"), "bash");
  const effect = (command: string) =>
    shellIntent(command, process.cwd(), undefined, "powershell").effect;
  assert.equal(effect("Get-Location"), "read");
  assert.equal(effect("Get-Content .env"), "credentials");
  assert.equal(effect("Remove-Item file"), "delete");
  assert.equal(effect("npm login"), "login");
  assert.equal(
    effect("Write-Output $(Set-Content file value)"),
    "irreversible",
  );
  const remote = shellIntent("touch file", "/srv/work", "ssh:remote");
  assert.ok(remote.targets.some((target) => target.value === "/srv/work/file"));
});

test("native copies run local foreground and background commands in their own directory", async (ctx) => {
  mode(ctx, "native");
  const { core, home } = fixture(ctx);
  const chat = await core.conversations.create({ workspaceMode: "isolated" });
  core.conversations.change(chat.id, { permission: "full" });
  const tools = registry(core, chat.id, uid(), ctx.signal);
  const root = core.s.need(chat.workspaceId).root;
  assert.equal(tools[windows ? "bash" : "powershell"], undefined);
  const path = join("nested", "note.txt");
  await tools.write.call({ path, content: "你好" });
  assert.equal((await tools.read.call({ path })).text, "你好");
  assert.equal(readFileSync(join(root, path), "utf8"), "你好");
  assert.equal(existsSync(join(home, "workspace", path)), false);
  const command = windows
    ? "Write-Output ('你好 ' + $PWD.Path)"
    : 'echo 你好 "$PWD"';
  for (const background of [false, true]) {
    const job = await tools[shell].call({ command, background });
    const result = background
      ? await tools.process.call({ action: "wait", id: job.id })
      : job;
    assert.equal(result.status, "completed", result.output);
    assert.equal(result.output.trim(), `你好 ${root}`);
  }
  const job = await tools[shell].call({
    command: windows ? "Start-Sleep 30" : "sleep 30",
    background: true,
  });
  assert.equal(
    (await tools.process.call({ action: "stop", id: job.id })).status,
    "cancelled",
  );
});

test("sandbox selection covers shared workspaces and fails closed on unsupported hosts", async (ctx) => {
  mode(ctx, "sandbox");
  const { core, home } = fixture(ctx);
  core.conversations.change("main", { permission: "full" });
  const tools = registry(core, "main", uid(), ctx.signal);
  const outside = join(home, "outside.txt");
  writeFileSync(outside, "outside");
  for (const background of [false, true]) {
    const call = tools[shell].call({ command: `cat '${outside}'`, background });
    if (!sandboxAvailable) {
      await assert.rejects(call, { statusCode: 403 });
      continue;
    }
    const job = await call;
    const result = background
      ? await tools.process.call({ action: "wait", id: job.id })
      : job;
    assert.equal(result.status, "failed");
    assert.match(result.output, /No such file/);
  }
});

test("unknown execution modes fail before spawning a command", (ctx) => {
  mode(ctx, "invalid");
  assert.throws(
    () => localHost.exec(process.cwd(), "echo hello", 5, ctx.signal),
    /SUO_LOCAL_EXECUTION/,
  );
});
