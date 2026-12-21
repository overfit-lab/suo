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
import { registry, type ToolScope } from "../packages/tools/index.ts";

function setup(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "suo-execution-"));
  const project = join(root, "project");
  mkdirSync(project);
  const core = new Suo(join(root, "private"));
  const ctrl = new AbortController();
  let chat = "main";
  const tools = (scope: ToolScope = {}) =>
    registry(
      core,
      scope.worker ? core.s.need(scope.worker.id).chat : chat,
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
    const projectChat = core.chats.new({ work_in: id }).id;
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
test("Code Mode runs isolated JS, composes approved calls and keeps only run-scoped JSON", async (t) => {
  const { core, tools } = setup(t);
  const r = tools();
  const first = await r.code_mode.call({
    code: `
  const [now,session]=await Promise.all([tools.time_get(),tools.status_get()]);
  state.example = session.chat; return [typeof require,typeof process,typeof fetch, typeof WebAssembly,typeof tools.code_mode, !!now.now];`,
  });
  assert.deepEqual(first, [
    "undefined",
    "undefined",
    "undefined",
    "undefined",
    "undefined",
    true,
  ]);
  assert.equal(
    await r.code_mode.call({ code: "return state.example" }),
    "main",
  );
  assert.equal(
    await tools().code_mode.call({ code: "return state.example" }),
    null,
  );
  await assert.rejects(
    r.code_mode.call({ code: `state.example='wrong';throw Error('stop')` }),
    /stop/,
  );
  assert.equal(
    await r.code_mode.call({ code: "return state.example" }),
    "main",
  );
  assert.equal(
    core.s.all("operation").filter((r) => r.source === "code_mode").length,
    2,
  );
  core.tree.save("main", "禁止写入", {
    phase: "before_action",
    on: "artifact_create",
    root: { type: "stop" },
  });
  await assert.rejects(
    r.code_mode.call({
      code: `return tools.artifact_create({title:'bad',content:'no'})`,
    }),
    /阻止/,
  );
  assert.equal(core.s.all("file").length, 0);
  assert.equal(
    (await r.tool_search.call({ query: "artifact_get" })).items[0].name,
    "artifact_get",
  );
});
test("After interrupting a cell, a long sequence of nested tools can finish in the same turn", async (t) => {
  const { tools } = setup(t);
  const r = tools();
  await assert.rejects(
    r.code_mode.call({ code: "while(true){}" }),
    /interrupted|timed out/,
  );
  const result = await r.code_mode.call({
    code: `const results = []; for (let i=0;i<40;i++) results.push((await tools.time_get()).now); return results`,
  });
  assert.equal(result.length, 40);
  assert.ok(result.every(Boolean));
  assert.ok(await r.time_get.call({}));
});
test("Read-only, delegated and worker capabilities are intersected with role, workspace and web routing", async (t) => {
  const { core, tools, bind, project } = setup(t);
  assert.ok(tools().bash);
  const projectId = await bind();
  const read = tools({ readOnly: true });
  assert.ok(read.read && read.grep && read.web_fetch);
  assert.equal(read.artifact_create, undefined);
  assert.equal(read.bash, undefined);
  assert.deepEqual(
    await read.code_mode.call({
      code: "return [typeof tools.write, typeof tools.task_create]",
    }),
    ["undefined", "undefined"],
  );
  const limited = tools({ limited: true });
  assert.equal(limited.web_search, undefined);
  assert.equal(limited.code_mode, undefined);
  const worker = core.task("main", "附件");
  const assigned = tools({ worker });
  assert.ok(assigned.code_mode);
  assert.equal(assigned.read, undefined);
  assert.equal(assigned.web_fetch, undefined);
  const task = core.task("main", "查阅项目", {
    projectId,
    access: { web: true, workspace: "read" },
  });
  const scoped = tools({ worker: task });
  assert.ok(scoped.read && scoped.web_search);
  assert.equal(scoped.write, undefined);
  assert.equal(scoped.history_search, undefined);
  writeFileSync(join(project, "x"), "ok");
  assert.equal((await scoped.read.call({ path: "x" })).text, "ok");
  const other = tools({ backend: "codex" });
  assert.equal(other.web_search, undefined);
  assert.equal(other.code_mode, undefined);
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
  await assert.rejects(routed.web_search.call({ query: "test" }), /authoriz/);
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
  const write = r.code_mode.call({
    code: `return tools.write({path:'out.txt',content:'original'})`,
  });
  await decide(true, "write");
  const { hash } = await write;
  const pending = r.edit.call({
    path,
    hash,
    oldText: "original",
    newText: "edited",
  });
  await decide(true, "edit");
  await pending;
  assert.equal(readFileSync(file, "utf8"), "edited");
  const stale = assert.rejects(
    r.write.call({ path, hash, content: "stale" }),
    /changed/,
  );
  await decide(true, "write");
  await stale;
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
  await assert.rejects(tools().process.call({ id, action: "stop" }));
  assert.equal(
    (await r.process.call({ id, action: "stop" })).status,
    "cancelled",
  );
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
  const { core, tools, decide } = setup(t);
  const row = core.mcp.add("sample", {
    transport: "stdio",
    command: process.execPath,
    args: [resolve("tests/mcp.mjs")],
  });
  const {
    tools: [{ name }],
  } = await core.mcp.discover(row.id);
  await action(core, "main", "mcp.authorize", { id: row.id, allowed: [name] });
  const result = tools().code_mode.call({
    code: `const rows=await tools.${name}({value:'approved'});return rows[0].text`,
  });
  await decide(true, name);
  assert.equal(await result, "approved");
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
    r.code_mode.call({
      code: `return tools.write({path:'blocked',content:'x'})`,
    }),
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
    await req.tools.code_mode.call({
      code: `
      const {text}=await tools.read({path:'amounts.txt'});
      const sum=text.trim().split('\\n').reduce((a,b)=>a+Number(b),0);
      const {id}=await tools.artifact_create({title:'sum.txt',content:String(sum)});
      await tools.result_submit({summary:'已计算',files:[id]});`,
    });
    return "已提交";
  };
  await core.background(task);
  const done = core.s.need(task.id);
  assert.equal(done.status, "completed", done.error);
  assert.equal(done.result, "已计算");
  assert.equal(core.chats.readFile(done.artifacts[0], "main"), "27");
});
test(
  "An infinite microtask loop cannot starve the code execution deadline",
  { timeout: 15000 },
  async (t) => {
    const r = setup(t).tools();
    await assert.rejects(
      r.code_mode.call({ code: `while (true) await Promise.resolve()` }),
      /interrupted|timed out/,
    );
    assert.equal(await r.code_mode.call({ code: `return 42` }), 42);
  },
);
