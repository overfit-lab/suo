import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  existsSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { action, slash } from "../packages/core/commands.ts";
import { uid } from "../packages/storage/index.ts";
import { registry, type ToolScope } from "./tools.ts";
import { fixture } from "./fixture.ts";
import { testModel } from "./assistant.ts";
import { commandEffect, verdict } from "./tools.ts";

async function setup(t: TestContext) {
  const { core } = fixture(t);
  const directory = mkdtempSync(join(tmpdir(), "suo-permission-"));
  const ctrl = new AbortController();
  t.after(() => {
    ctrl.abort();
    rmSync(directory, { recursive: true, force: true });
  });
  const { id } = await action(core, "main", "project.add", { title: "示例" });
  await action(core, "main", "project.bind", {
    id,
    confirmed: true,
    directory,
  });
  const projectChat = core.conversations.new({ projectId: id }).id;
  const tools = (scope?: ToolScope) =>
    registry(
      core,
      projectChat,
      uid(),
      AbortSignal.any([ctrl.signal, AbortSignal.timeout(8000)]),
      scope,
    );
  const set = (permission: string) =>
    core.conversations.change(projectChat, { backend: testModel, permission });
  const pending = () => {
    const list = core.s.byStatus("approval", "pending");
    assert.equal(list.length, 1);
    return list[0];
  };
  const decide = (allow: boolean) => {
    const row = pending();
    return core.decide(row.id, allow, row.hash, row.revision);
  };
  return { core, tools, directory, set, pending, decide, projectChat };
}

test("Previously saved choices retain their scope when reopening the store", async (context) => {
  const { core, restart } = fixture(context);
  const ask = core.conversations.new({ title: "询问", backend: testModel });
  const external = core.conversations.new({ title: "外部助手", backend: "fixture" });
  core.conversations.change("main", { permission: "plan" });
  core.conversations.change(ask.id, { permission: "ask" });
  core.conversations.change(external.id, { permission: "plan" });
  core.conversations.change(external.id, { backend: testModel });
  assert.equal(core.s.need(external.id).permission, "plan");
  core.conversations.change(external.id, { backend: "fixture" });
  const reopened = await restart();
  assert.equal(reopened.s.need("main").permission, "plan");
  assert.equal(reopened.s.need(ask.id).permission, "ask");
  assert.equal(reopened.s.need(external.id).permission, "plan");
});

test("Permission choices are scoped to one conversation and expanding them via slash requires confirmation", async (t) => {
  const { core, set, tools, projectChat } = await setup(t);
  const options = await core.runtime.options(testModel);
  assert.equal(options.permission?.currentValue, "auto");
  assert.deepEqual(options.permission?.options.map((o) => o.value).sort(), [
    "ask",
    "auto",
    "full",
    "plan",
  ]);
  assert.throws(() => set("typo"));
  set("ask");
  for (const mode of ["auto", "full"]) {
    const cmd = `/permissions ${mode.toUpperCase()}`;
    const preview = await slash(core, projectChat, cmd);
    assert.ok("confirm" in preview && preview.confirm);
    assert.notEqual(core.s.need(projectChat).permission, mode);
    await slash(core, projectChat, cmd, true);
    assert.equal(core.s.need(projectChat).permission, mode);
  }
  const other = core.conversations.new({ title: "另一个聊天", backend: testModel });
  assert.match((await slash(core, other.id, "/permissions")).text, /auto/);
  await slash(core, projectChat, "/permissions plan");
  const readonly = tools();
  assert.ok(readonly.read);
  assert.equal(
    (await readonly.bash.call({ command: "echo hello | cat" })).output,
    "hello\n",
  );
  for (const command of [
    "echo hi > new",
    "pwd && rm file",
    "npm test",
    "cat .env",
  ])
    await assert.rejects(readonly.bash.call({ command }), { statusCode: 403 });
  assert.equal(readonly.write, undefined);
});

test("Ask allows inspections and asks separately for each change", async (t) => {
  const { core, directory, tools, decide, set } = await setup(t);
  set("ask");
  const first = tools();
  const once = first.bash.call({ command: "echo once > approved" });
  await decide(true);
  assert.equal((await once).exitCode, 0);
  assert.equal(
    (await first.bash.call({ command: "cat approved" })).output,
    "once\n",
  );
  const write = first.write.call({ path: "unauthorized", content: "test" });
  await decide(false);
  await assert.rejects(write);
  assert.equal(first.workspace_request, undefined);
  for (const next of [first, tools()]) {
    const pending = next.bash.call({ command: "touch unauthorized" });
    await decide(false);
    await assert.rejects(pending);
  }
  assert.equal(existsSync(join(directory, "unauthorized")), false);
  assert.equal(core.waiting.size, 0);
});

test("Auto runs local builds, tests and edits and asks about sensitive effects in compound commands", async (t) => {
  const { core, tools, directory, decide, pending } = await setup(t);
  const r = tools();
  await r.write.call({ path: "notes.txt", content: "hello\nworld\n" });
  await r.write.call({
    path: "package.json",
    content: JSON.stringify({
      scripts: { test: "echo passed", build: "echo done > output.txt" },
    }),
  });
  assert.equal(
    (await r.bash.call({ command: "npm test && npm run build" })).exitCode,
    0,
  );
  assert.equal(readFileSync(join(directory, "output.txt"), "utf8"), "done\n");
  for (const [command, pattern] of [
    ["pwd", /suo-permission/],
    ["ls -la", /notes.txt/],
    ["cat notes.txt", /world/],
    ["head -n 1 notes.txt", /^hello\n$/],
    ["grep hello notes.txt", /hello/],
    ["mkdir -p build && echo ok > build/status && cat build/status", /ok/],
    ["echo 'git push' | cat", /git push/],
  ] as const) {
    assert.match((await r.bash.call({ command })).output, pattern);
  }
  assert.equal(core.s.all("approval").length, 0);
  for (const command of [
    "cat .env",
    "cat ~/.ssh/config",
    "touch bad; rm notes.txt",
    "echo $(rm notes.txt)",
    "bash -c 'rm notes.txt'",
    "find . -name notes.txt -delete",
    "git reset --hard",
    "rm notes.txt",
  ]) {
    const result = r.bash.call({ command });
    assert.equal(pending().details.args.command, command);
    await decide(false);
    await assert.rejects(result);
  }
  assert.equal(existsSync(join(directory, "bad")), false);
  assert.equal(
    readFileSync(join(directory, "notes.txt"), "utf8"),
    "hello\nworld\n",
  );
});

test("Composite commands retain the strictest effect across stages and redirects", async (t) => {
  const { core, directory } = await setup(t);
  for (const [command, expected] of [
    ["git status && git diff --stat", "read"],
    ["rg -n 'hello' . | head -20", "read"],
    ["git status && git push origin main", "send"],
    ["git -C . push", "send"],
    ["curl -X POST https://example.invalid", "send"],
    ["echo test | npm publish", "publish"],
    ["echo test > .env", "credentials"],
    ["echo ok > file.txt", "change"],
    ["cat .env && rm data", "credentials"],
  ]) {
    const effect = commandEffect(core.s, directory, command);
    assert.equal(effect, expected, command);
    assert.equal(
      verdict("auto", effect),
      ["read", "change"].includes(expected) ? "allow" : "ask",
    );
    assert.equal(verdict("full", effect), "allow");
  }
});

test("Full Access allows outside-workspace changes and credential access without approval", async (t) => {
  const { core, tools, set, directory } = await setup(t);
  const chat = core.conversations.new({ title: "其他项目", backend: testModel });
  const other = mkdtempSync(join(tmpdir(), "suo-other-"));
  t.after(() => rmSync(other, { recursive: true, force: true }));
  const { id } = await action(core, chat.id, "project.add", {
    title: "其他项目",
  });
  await action(core, chat.id, "project.bind", {
    id,
    confirmed: true,
    directory: other,
  });
  symlinkSync(other, join(directory, "alias"), "dir");
  set("full");
  const r = tools();
  const outsideFile = join(other, "written.txt");
  await r.write.call({ path: outsideFile, content: "ok" });
  assert.equal(readFileSync(outsideFile, "utf8"), "ok");
  await r.bash.call({ command: `cd '${other}' && touch good` });
  await r.bash.call({ command: "echo hi > alias/via-alias" });
  assert.equal(existsSync(join(other, "good")), true);
  assert.equal(readFileSync(join(other, "via-alias"), "utf8"), "hi\n");
  await r.write.call({ path: ".env", content: "TOKEN=demo" });
  assert.equal((await r.read.call({ path: ".env" })).text, "TOKEN=demo");
  assert.equal((await r.read.call({ path: "alias/written.txt" })).text, "ok");
  assert.equal(core.s.byStatus("approval", "pending").length, 0);
});

test("Full Access retains directory consent, explicit behavior rules and disabled permissions", async (t) => {
  const { core, tools, set, directory, decide, pending, projectChat } =
    await setup(t);
  set("full");
  const r = tools();
  await r.bash.call({ command: "echo ready > result" });
  assert.equal(readFileSync(join(directory, "result"), "utf8"), "ready\n");
  await r.bash.call({ command: "rm result" });
  assert.equal(existsSync(join(directory, "result")), false);
  // Full Access permits login commands, while auto/ask keep login blocked.
  const loginCheck = await r.bash.call({ command: "echo login && npm --version" });
  assert.equal(loginCheck.status, "completed");
  set("auto");
  await assert.rejects(
    tools().bash.call({ command: "npm login" }),
    /Complete login yourself/,
  );
  set("full");
  core.tree.save(projectChat, "每次询问", {
    phase: "before_action",
    on: "bash",
    root: { type: "ask" },
  });
  const guarded = r.bash.call({ command: "touch blocked" });
  assert.equal(pending().details.args.command, "touch blocked");
  await decide(false);
  await assert.rejects(guarded);
  core.tree.save(projectChat, "停止", {
    phase: "before_action",
    on: "bash",
    root: { type: "stop" },
  });
  await assert.rejects(r.bash.call({ command: "touch blocked" }), /阻止/);
  core.tree.toggle("native", false, core.tree.root().revision);
  await assert.rejects(r.write.call({ path: "blocked", content: "x" }), /denied/);
  assert.equal(existsSync(join(directory, "blocked")), false);
});

test("A subdirectory inside the active workspace remains editable even when bound separately", async (context) => {
  const { core, tools, directory, set } = await setup(context);
  set("full");
  const parent = tools();
  const nested = mkdtempSync(join(directory, "module-"));
  const path = join(nested.slice(directory.length + 1), "report.txt");
  await parent.write.call({ path, content: "original" });
  const chat = core.conversations.new({ title: "独立模块", backend: testModel });
  const { id } = await action(core, chat.id, "project.add", { title: "模块" });
  await action(core, chat.id, "project.bind", {
    id,
    directory: nested,
    confirmed: true,
  });
  await parent.edit.call({
    path,
    edits: [{ oldText: "original", newText: "edited" }],
  });
  assert.equal(readFileSync(join(directory, path), "utf8"), "edited");
  await parent.bash.call({ command: `echo changed > ${path}` });
  assert.equal(readFileSync(join(directory, path), "utf8"), "changed\n");
});

test("background tasks keep their creation permission while new tasks follow later changes", async (t) => {
  const { core, set, tools, decide } = await setup(t);
  const create = (origin = tools()) =>
    origin.create_task.call({
      title: "测试",
      goal: "统计",
      auto: false,
      capability: { workspace: "shell" },
    });
  const early = await create();
  set("full");
  const full = await create();
  assert.equal(core.s.need(early.id).mode, "auto");
  assert.equal(core.s.need(full.id).mode, "full");
  set("ask");
  const askedCall = create();
  await decide(true);
  const asked = await askedCall;
  assert.equal(core.s.need(asked.id).mode, "ask");
});

test("Full Access calls an authorized application once and respects later revocation", async (t) => {
  const { core, set, tools } = await setup(t);
  set("full");
  const row = core.mcp.add("echo", {
    transport: "stdio",
    command: process.execPath,
    args: [resolve("tests/mcp.mjs")],
  });
  const {
    tools: [{ name }],
  } = await core.mcp.discover(row.id);
  await action(core, "main", "mcp.authorize", { id: row.id, allowed: [name] });
  const echo = tools()[name];
  const result = await echo.call({ value: "hello" });
  assert.equal(result[0].text, "hello");
  assert.equal(
    core.s.byStatus("operation", "completed").filter((o) => o.title === name)
      .length,
    1,
  );
  assert.equal(core.s.all("approval").length, 0);
  await action(core, "main", "mcp.disable", { id: row.id });
  await assert.rejects(echo.call({ value: "revoked" }));
});
