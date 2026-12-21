import { defaultProjectId } from "../packages/contracts/project.ts";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { action } from "../packages/core/commands.ts";
import type { Suo } from "../packages/core/index.ts";
import { registry } from "../packages/tools/index.ts";
import { uid } from "../packages/storage/index.ts";
import { fixture, input, idle } from "./fixture.ts";
import { setup } from "./server.ts";

function addedProjects(core: Suo) {
  return core.s.all("project").filter((p) => p.id !== defaultProjectId);
}
function folder(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "suo-project-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  writeFileSync(join(directory, "example.ts"), 'const prompt = "take notes"');
  writeFileSync(join(directory, ".env"), "protected");
  return directory;
}
function pending(core: Suo) {
  const [request] = core.s.byStatus("approval", "pending");
  assert.ok(request, "expected owner approval");
  return request;
}
function consent(core: Suo, allow = true, choice = {}) {
  const request = pending(core);
  return core.decide(request.id, allow, request.hash, request.revision, choice);
}
function session(t: TestContext) {
  const directory = folder(t);
  const context = fixture(t);
  const { core } = context;
  const ctrl = new AbortController();
  t.after(() => ctrl.abort());
  const tools = registry(core, "main", uid(), ctrl.signal);
  const args = { directory, reason: "检查提示词" };
  return { ...context, directory, ctrl, tools, args };
}

test("a one-time folder approval waits in the worker while the owner continues chatting", async (t) => {
  const { core, directory } = session(t);
  core.runtime.run = async ({ tools, input, context }) => {
    if (context.reports?.length) return String(context.reports[0].result ?? "");
    if (input === "下一轮") {
      await assert.rejects(tools.read.call({ path: "example.ts" }));
      return "默认项目";
    }
    if (tools.task_create) {
      await tools.task_create.call({
        title: input,
        directory,
        goal: "查找提示词",
      });
      return "已交办";
    }
    assert.equal(tools.bash, undefined);
    assert.equal(tools.write, undefined);
    await assert.rejects(tools.read.call({ path: ".env" }));
    const { items } = await tools.grep.call({ query: "prompt" });
    const { text } = await tools.read.call({ path: items[0].path });
    await tools.result_submit.call({ summary: text });
    return text;
  };
  core.submit("main", input("查阅目录"), "web");
  for (
    let i = 0;
    i < 100 && !core.s.byStatus("approval", "pending").length;
    i++
  )
    await sleep(10);
  assert.equal(pending(core).details.directory, directory);
  assert.equal(pending(core).details.workspace.access, "read");
  const followup = core.submit("main", input("下一轮"), "cli");
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(core.s.msg(followup.messageId).status, "done");
  assert.equal(core.s.messages("main").at(-1)!.text, "默认项目");
  await consent(core);
  await idle(core);
  await core.poll();
  await idle(core);
  assert.match(core.s.messages("main").at(-1)!.text, /take notes/);
  assert.equal(addedProjects(core).length, 0);
  core.submit("main", input("下一轮"), "web");
  await idle(core);
  assert.equal(core.s.messages("main").at(-1)!.text, "默认项目");
});

test("a workspace task can receive a directory from the owner, with shell commands gated separately", async (t) => {
  const { core, tools, directory } = session(t);
  const creation = tools.task_create.call({
    title: "扫描仓库",
    directory: null,
    auto: false,
    goal: "检查提示词",
    access: { workspace: "shell" },
  });
  const preview = pending(core);
  assert.equal(preview.details.workspace.task, true);
  assert.equal(core.s.all("task").length, 0);
  await consent(core, true, { directory });
  const task = core.controlTask((await creation).id, "start");
  await assert.rejects(tools.read.call({ path: "example.ts" }));
  core.runtime.run = async ({ tools }) => {
    assert.equal(tools.workspace_request, undefined);
    const result = await tools.bash.call({
      command: "cat example.ts && rm example.ts",
    });
    return result.output;
  };
  const run = core.background(task);
  for (
    let i = 0;
    i < 100 && !core.s.byStatus("approval", "pending").length;
    i++
  )
    await sleep(10);
  const bash = pending(core);
  assert.equal(bash.details.name, "bash");
  assert.equal(bash.details.directory, directory);
  assert.equal(bash.details.args.command, "cat example.ts && rm example.ts");
  await consent(core);
  await run;
  assert.match(core.s.need(task.id).result, /take notes/);
  assert.equal(addedProjects(core).length, 0);
  assert.throws(
    () => core.controlTask(task.id, "resume", { confirmed: true }),
    /authorization expired/,
  );
});

test("binding through a pending task persists the directory, reuses the project and isolates other chats", async (t) => {
  const { core, tools, directory, restart } = session(t);

  const task = tools.task_create.call({
    title: "扫描",
    goal: "查阅项目文件",
    directory,
    auto: false,
  });
  await consent(core, true, { bind: true });
  assert.equal((await task).access.workspace, "read");
  const [project] = addedProjects(core);
  assert.equal(project.directory, directory);
  const next = await restart();
  const signal = AbortSignal.timeout(5000);
  const chat = next.chats.new({ title: "独立聊天" });
  const other = registry(next, chat.id, uid(), signal);
  await assert.rejects(other.read.call({ path: "example.ts" }));
  const main = registry(next, "main", uid(), signal);
  await main.workspace_request.call({
    projectId: project.id,
    reason: "查阅项目",
  });
  assert.match(
    (await main.read.call({ path: "example.ts" })).text,
    /take notes/,
  );
  const request = other.workspace_request.call({
    directory,
    reason: "重新使用",
  });
  await consent(next, true, { bind: true });
  await request;
  assert.equal(addedProjects(next).length, 1);
  assert.equal(next.s.need(chat.id).projectId, defaultProjectId);
  await action(next, "main", "project.unbind", { id: project.id });
  for (const tools of [main, other])
    await assert.rejects(tools.read.call({ path: "example.ts" }), /authoriz/);
});

test("owner denial, cancellation and timeout never create a task or bind a directory", async (t) => {
  const { core, tools, directory, ctrl, args } = session(t);
  const no = assert.rejects(
    tools.task_create.call({
      title: "检索",
      goal: "查文案",
      directory,
      auto: false,
    }),
    /denied/,
  );
  await consent(core, false);
  await no;
  assert.equal(core.s.all("task").length, 0);
  await assert.rejects(tools.workspace_request.call(args), /denied/);
  assert.equal(core.s.all("approval").length, 1);
  const next = registry(core, "main", uid(), ctrl.signal);
  const timeout = assert.rejects(next.workspace_request.call(args), /expired/);
  await core.poll(pending(core).expires + 1);
  await timeout;
  const interrupted = assert.rejects(next.workspace_request.call(args));
  const a = pending(core);
  ctrl.abort();
  await interrupted;
  await assert.rejects(
    core.decide(a.id, true, a.hash, a.revision, { bind: true }),
  );
  assert.equal(addedProjects(core).length, 0);
  assert.equal(core.s.byStatus("approval", "pending").length, 0);
});

test("approval is tied to the real directory, preview and current permissions", async (t) => {
  const { core, tools, directory, args, home } = session(t);
  for (const path of [
    home,
    join(home, "artifacts"),
    ".",
    "/",
    join(directory, ".env"),
  ])
    await assert.rejects(
      tools.workspace_request.call({ ...args, directory: path }),
    );
  assert.equal(core.s.all("approval").length, 0);
  const alias = join(folder(t), "project");
  symlinkSync(directory, alias, "dir");
  const reading = assert.rejects(
    tools.workspace_request.call({ ...args, directory: alias }),
    /denied/,
  );
  const a = pending(core);
  assert.equal(a.details.directory, directory);
  await assert.rejects(core.decide(a.id, true, "modified", a.revision));
  await assert.rejects(core.decide(a.id, true, a.hash, a.revision + 1));
  await assert.rejects(consent(core, true, { directory: folder(t) }));
  const old = join(folder(t), "old");
  renameSync(directory, old);
  mkdirSync(directory);
  await assert.rejects(consent(core, true, { bind: true }), /Directory changed/);
  await consent(core, false);
  await reading;
  const next = registry(core, "main", uid(), AbortSignal.timeout(5000));
  const another = assert.rejects(next.workspace_request.call(args), /denied/);
  core.chats.change("main", { permission: "plan" });
  await assert.rejects(consent(core, true, { bind: true }), /authorization changed/);
  await consent(core, false);
  await another;
  assert.equal(addedProjects(core).length, 0);
});

test("the tree can stop direct and delegated access and restricted runs cannot elevate themselves", async (t) => {
  const { core, tools, directory, args, ctrl } = session(t);
  for (const scope of [
    { limited: true },
    { readOnly: true },
    { worker: core.task("main", "查看附件") },
  ]) {
    const isolated = registry(core, "main", uid(), ctrl.signal, scope);
    assert.equal(isolated.workspace_request, undefined);
    assert.equal(isolated.task_create, undefined);
  }
  core.tree.save("main", "拒绝目录申请", {
    on: "workspace_request",
    phase: "before_action",
    root: { type: "stop" },
  });
  await assert.rejects(tools.workspace_request.call(args), /阻止/);
  await assert.rejects(
    tools.task_create.call({
      title: "测试",
      goal: "查文案",
      directory,
      auto: false,
    }),
    /阻止/,
  );
  assert.equal(core.s.all("approval").length, 0);
});

test("one code cell can request access and read immediately after approval", async (t) => {
  const { core, tools, args } = session(t);
  const result = tools.code_mode.call({
    code: `await tools.workspace_request(${JSON.stringify(args)});return (await tools.read({path:'example.ts'})).text;`,
  });
  for (
    let i = 0;
    i < 300 && !core.s.byStatus("approval", "pending").length;
    i++
  )
    await sleep(10);
  await consent(core);
  assert.match(await result, /take notes/);
});

test("Web decisions consume a single request even when submitted twice", async (t) => {
  const { core, url } = await setup(t);
  const directory = folder(t);
  const tools = registry(core, "main", uid(), AbortSignal.timeout(5000));
  const response = tools.workspace_request.call({
    reason: "读取目录",
    directory,
  });
  const a = pending(core);
  const decide = () =>
    fetch(`${url}/approvals/${a.id}/decision`, {
      method: "POST",
      headers: { "x-suo": "1", "content-type": "application/json" },
      body: JSON.stringify({
        allow: true,
        bind: true,
        hash: a.hash,
        expectedRevision: a.revision,
      }),
    });
  assert.equal((await decide()).status, 200);
  assert.equal((await decide()).status, 409);
  assert.equal((await response).bound, true);
  assert.equal(addedProjects(core).length, 1);
});

test("restarting discards a one-time grant before a queued task can run", async (t) => {
  const { core, tools, directory, restart } = session(t);
  const creation = tools.task_create.call({
    directory,
    title: "核对",
    goal: "校对文案",
    auto: false,
  });
  await consent(core);
  const task = await creation;
  const next = await restart();
  assert.equal(next.s.need(task.id).status, "needs_review");
  assert.throws(
    () => next.controlTask(task.id, "resume", { confirmed: true }),
    /authorization expired/,
  );
  const worker = registry(next, "main", uid(), AbortSignal.timeout(5000), {
    worker: task,
  });
  assert.equal(worker.read, undefined);
});

test(
  "an external assistant sees only approved file tools on the live MCP connection",
  { timeout: 20000 },
  async (t) => {
    const { core, url } = await setup(t);
    const directory = folder(t);
    const token = uid();
    const tools = registry(core, "main", uid(), AbortSignal.timeout(18000), {
      backend: "codex",
    });
    core.runtime.bridges.set(token, tools);
    const client = new Client({ name: "test", version: "1" });
    t.after(async () => {
      core.runtime.bridges.delete(token);
      await client.close();
    });
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [join(process.cwd(), "apps/mcp-bridge/index.ts")],
        env: { SUO_BRIDGE_URL: url, SUO_BRIDGE_TOKEN: token },
      }),
    );
    const names = async () =>
      (await client.listTools()).tools.map((tool) => tool.name);
    assert.ok((await names()).includes("suo_write"));
    const request = client.callTool({
      name: "suo_workspace_request",
      arguments: { directory, reason: "检查提示词" },
    });
    for (
      let i = 0;
      i < 400 && !core.s.byStatus("approval", "pending").length;
      i++
    )
      await sleep(10);
    await consent(core);
    const grant = await request;
    assert.ok(!grant.isError, JSON.stringify(grant));
    const after = await names();
    const content = grant.content[0];
    assert.ok(content.type === "text");
    const mounted = JSON.parse(content.text).tools as string[];
    assert.ok(mounted.includes("suo_read"));
    assert.ok(mounted.every((name) => after.includes(name)));
    assert.ok(after.includes("suo_read"));
    assert.ok(!after.includes("suo_write"));
    assert.ok(!after.includes("suo_bash"));
    const response = await client.callTool({
      name: "suo_read",
      arguments: { path: "example.ts" },
    });
    assert.match(JSON.stringify(response.content), /take notes/);
  },
);

test("replacing a bound folder requires renewed consent and keeps older tasks revoked", async (t) => {
  const { core, tools, directory, args, ctrl } = session(t);
  const initial = tools.workspace_request.call(args);
  await consent(core, true, { bind: true });
  await initial;
  const task = core.task("main", "查阅项目", {
    projectId: addedProjects(core)[0].id,
    access: { workspace: "read" },
  });
  renameSync(directory, join(folder(t), "old"));
  mkdirSync(directory);
  writeFileSync(join(directory, "example.ts"), "new contents");
  await assert.rejects(tools.read.call({ path: "example.ts" }), /Directory changed/);
  const renewed = tools.workspace_request.call(args);
  await consent(core, true, { bind: true });
  await renewed;
  assert.equal(
    (await tools.read.call({ path: "example.ts" })).text,
    "new contents",
  );
  assert.equal(addedProjects(core).length, 1);
  assert.equal(
    registry(core, "main", uid(), ctrl.signal, { worker: task }).read,
    undefined,
  );
  assert.throws(() => core.controlTask(task.id, "start"), /authorization expired/);
});
