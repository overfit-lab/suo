import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  rmSync,
  writeFileSync,
  mkdirSync,
  symlinkSync,
  readFileSync,
  existsSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { testModel } from "./assistant.ts";
import { Suo } from "../packages/core/index.ts";
import { action } from "../packages/core/commands.ts";
import { uid } from "../packages/storage/index.ts";
import { registry, type ToolScope } from "./tools.ts";
import { testCore } from "./testCore.ts";

function setup(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "suo-execution-"));
  const project = join(root, "project");
  mkdirSync(project);
  const core = testCore(new Suo(join(root, "private")));
  const ctrl = new AbortController();
  let chat = "main";
  const tools = (scope: ToolScope = {}) =>
    registry(
      core,
      scope.worker ? core.s.need(scope.worker.id).conversationId : chat,
      uid(),
      ctrl.signal,
      scope,
    );
  async function bind() {
    const { id } = await action(core, "main", "project.add", { title: "文档" });
    await action(core, "main", "project.bind", {
      id,
      confirmed: true,
      directory: project,
    });
    const projectChat = core.conversations.new({ projectId: id }).id;
    core.conversations.change(projectChat, { permission: "ask" });
    chat = projectChat;
    return id;
  }
  async function decide(allow: boolean, expect: string) {
    for (let i = 0; i < 500; i++) {
      const row = core.s.all("approval").find((r) => r.status === "pending");
      if (row) {
        assert.equal(row.details.name, expect);
        return core.decide(row.id, allow, row.hash, row.revision);
      }
      await sleep(10);
    }
    assert.fail("Missing permission for " + expect);
  }
  t.after(async () => {
    ctrl.abort();
    await core.close();
    rmSync(root, { recursive: true, force: true });
  });
  return { root, core, ctrl, project, tools, bind, decide };
}
test("Read-only, delegated and worker capabilities are intersected with role, workspace and web routing", async (t) => {
  const { core, tools, bind, project } = setup(t);
  assert.ok(tools().bash);
  const projectId = await bind();
  const read = tools({ readOnly: true });
  assert.ok(read.read && read.grep && read.web_fetch);
  assert.equal(read.artifact_create, undefined);
  assert.equal(read.bash, undefined);
  assert.equal(read.write, undefined);
  assert.equal(read.create_task, undefined);
  const worker = core.task("main", "附件");
  const assigned = tools({ worker });
  assert.equal(assigned.read, undefined);
  assert.equal(assigned.web_fetch, undefined);
  const task = core.task("main", "查阅项目", {
    projectId,
    capability: { web: true, workspace: "read" },
  });
  const scoped = tools({ worker: task });
  assert.ok(scoped.read && scoped.web_search);
  assert.equal(scoped.write, undefined);
  assert.equal(scoped.history_search, undefined);
  writeFileSync(join(project, "x"), "ok");
  assert.equal((await scoped.read.call({ path: "x" })).text, "ok");
  const other = tools({ backend: "codex" });
  assert.equal(other.web_search, undefined);
  const found = await other.tool_search.call({ query: "suo_schedule_get" });
  assert.equal(found.items[0].name, "suo_schedule_get");
  core.runtime.adapters.fixture = [process.execPath];
  await action(core, "main", "config", {
    values: { "web.fixture.search": "suo", "web.fixture.browser": "suo" },
  });
  const routed = tools({ backend: "fixture" });
  assert.ok(routed.web_search && routed.web_fetch && routed.browser);
  await action(core, "main", "config", {
    values: { "search.provider": "off", "web.browser": "off" },
  });
  assert.equal(tools().web_search, undefined);
  assert.equal(tools().browser, undefined);
  assert.ok(tools().web_fetch);
  await assert.rejects(
    routed.web_search.call({ query: "test" }),
    /disabled|authoriz/,
  );
});
test("Bound paths, recursive matching, user decisions, stale edits and binding revocation", async (t) => {
  const { core, bind, tools, project, decide, root } = setup(t);
  const id = await bind();
  mkdirSync(join(project, "nested"));
  writeFileSync(join(project, "nested", "x.txt"), "one\ntwo");
  writeFileSync(join(project, ".env"), "secret");
  writeFileSync(join(project, "a.pem"), "credentials");
  symlinkSync(join(root, "private"), join(project, "alias"), "dir");
  const r = tools();
  assert.deepEqual((await r.ls.call({})).items, [
    { path: "nested", folder: true },
  ]);
  assert.equal((await r.grep.call({ query: "two" })).items[0].line, 2);
  assert.equal(
    (await r.find.call({ query: ".txt" })).items[0].path,
    "nested/x.txt",
  );
  for (const path of [
    "../private/suo.sqlite",
    ".env",
    "a.pem",
    "alias/suo.sqlite",
    "/etc/passwd",
  ])
    await assert.rejects(r.read.call({ path }));
  const path = "out.txt";
  const file = join(project, path);
  const rejected = assert.rejects(
    r.write.call({ path, content: "bad" }),
    /authoriz/,
  );
  await decide(false, "write");
  await rejected;
  assert.ok(!existsSync(file));
  const write = r.write.call({ path: "out.txt", content: "original" });
  await decide(true, "write");
  await write;
  const pending = r.edit.call({
    path,
    edits: [{ oldText: "original", newText: "edited" }],
  });
  await decide(true, "edit");
  await pending;
  assert.equal(readFileSync(file, "utf8"), "edited");
  const missing = assert.rejects(
    r.edit.call({
      path,
      edits: [{ oldText: "nonexistent", newText: "stale" }],
    }),
    /Could not find/,
  );
  await decide(true, "edit");
  await missing;
  assert.equal(readFileSync(file, "utf8"), "edited");
  const task = core.task("main", "scoped", {
    projectId: id,
    access: { workspace: "read" },
  });
  const revoked = assert.rejects(
    r.write.call({ path: "future.txt", content: "bad" }),
    /authoriz/,
  );
  await action(core, "main", "project.unbind", { id });
  await decide(true, "write");
  await revoked;
  await action(core, "main", "project.bind", {
    id,
    confirmed: true,
    directory: project,
  });
  assert.equal(tools({ worker: task }).read, undefined);
  await assert.rejects(r.read.call({ path }), /authoriz/);
  assert.ok(!existsSync(join(project, "future.txt")));
});
test("Commands require approval, return real exit codes and clean up process groups", async (t) => {
  const { tools, bind, decide, ctrl, project } = setup(t);
  await bind();
  const r = tools();
  const blocked = assert.rejects(r.bash.call({ command: "touch forbidden" }));
  await decide(false, "bash");
  await blocked;
  assert.ok(!existsSync(join(project, "forbidden")));
  const pending = r.bash.call({ command: "echo test; exit 7" });
  await decide(true, "bash");
  const result = await pending;
  assert.equal(result.exitCode, 7);
  assert.equal(result.output.trim(), "test");
  const bg = r.bash.call({ command: "echo start; sleep 10", background: true });
  await decide(true, "bash");
  const { id } = await bg;
  assert.equal(
    (await r.process.call({ id, action: "status" })).status,
    "running",
  );
  const foreignStop = tools().process.call({ id, action: "stop" });
  await decide(true, "process");
  await assert.rejects(foreignStop, /No such process/);
  const stop = r.process.call({ id, action: "stop" });
  await decide(true, "process");
  assert.equal((await stop).status, "cancelled");
  const child = r.bash.call({
    command: "sleep 1; touch runaway",
    background: true,
  });
  await decide(true, "bash");
  await child;
  ctrl.abort();
  await sleep(1150);
  assert.ok(!existsSync(join(project, "runaway")));
});
test("Code Mode awaits the one approved external MCP call and receives its result", async (t) => {
  const { core, tools, decide, ctrl } = setup(t);
  const row = core.mcp.add("sample", {
    transport: "stdio",
    command: process.execPath,
    args: [resolve("tests/mcp.mjs")],
  });
  const {
    tools: [{ name }],
  } = await core.mcp.discover(row.id);
  await action(core, "main", "mcp.authorize", { id: row.id, allowed: [name] });
  const result = tools()[name].call({ value: "approved" }, ctrl.signal);
  await decide(true, name);
  assert.equal((await result)[0].text, "approved");
  assert.equal(
    core.s.all("operation").filter((o) => o.title === name).length,
    1,
  );
});
test("A revoked project stops active processes, and a cancelled code cell expires its pending decision", async (t) => {
  const { core, tools, ctrl, bind, decide, project } = setup(t);
  const id = await bind();
  const r = tools();
  const running = r.bash.call({
    command: "sleep 2; touch leaked",
    background: true,
  });
  await decide(true, "bash");
  await running;
  const cell = assert.rejects(
    r.write.call({ path: "blocked", content: "x" }),
  );
  for (let i = 0; i < 500 && !core.waiting.size; i++) await sleep(10);
  const consent = core.s.all("approval").find((a) => a.status === "pending");
  assert.ok(consent);
  await action(core, "main", "project.unbind", { id });
  await sleep(2200);
  assert.ok(!existsSync(join(project, "leaked")));
  ctrl.abort();
  await cell;
  assert.equal(core.s.need(consent.id).status, "expired");
  await assert.rejects(
    core.decide(consent.id, true, consent.hash, consent.revision),
  );
  assert.ok(!existsSync(join(project, "blocked")));
});
test("A delegated Pi run reads only its assigned directory and delivers the computed file", async (t) => {
  const { core, bind, project } = setup(t);
  const projectId = await bind();
  writeFileSync(join(project, "amounts.txt"), "12\n15\n");
  const task = core.task("main", "汇总", {
    projectId,
    backend: testModel,
    auto: true,
    access: { workspace: "read" },
  });
  core.runtime.run = async (req) => {
    assert.equal(req.allowWeb, false);
    assert.equal(req.tools.web_search, undefined);
    assert.equal(req.tools.write, undefined);
    assert.equal(req.tools.history_search, undefined);
    const { text } = await req.tools.read.call({ path: "amounts.txt" });
    const sum = text
      .trim()
      .split("\n")
      .reduce((a: number, b: string) => a + Number(b), 0);
    const { id } = await req.tools.artifact_create.call({
      title: "sum.txt",
      content: String(sum),
    });
    await req.tools.result_submit.call({ summary: "已计算", files: [id] });
    return "已提交";
  };
  await core.background(task);
  const done = core.s.need(task.id);
  assert.equal(done.status, "completed", done.error);
  assert.equal(done.result, "已计算");
  assert.equal(core.conversations.readFile(done.artifacts[0], "main"), "27");
});
