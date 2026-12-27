import { defaultProjectId } from "../packages/contracts/project.ts";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { action, slash } from "../packages/core/commands.ts";
import type { Suo } from "../packages/core/index.ts";
import { registry, type ToolScope } from "./tools.ts";
import { uid } from "../packages/storage/index.ts";
import { fixture } from "./fixture.ts";

function outside(ctx: TestContext) {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), "suo-folder-")));
  ctx.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

function tools(core: Suo, scope?: ToolScope, chat = "main") {
  return registry(core, chat, uid(), AbortSignal.timeout(8000), scope);
}

function configure(core: Suo, values: Record<string, unknown>) {
  return action(core, "main", "project.configure", {
    id: defaultProjectId,
    ...values,
  });
}

test("chats share a persistent file workspace while tasks receive only their requested access", async (ctx) => {
  const { core, home, restart } = fixture(ctx);
  assert.equal(
    core.s.need(defaultProjectId).directory,
    join(home, "workspace"),
  );
  assert.equal(core.s.need(defaultProjectId).quotaMB, 1024);
  assert.equal(core.s.need("main").projectId, defaultProjectId);
  const direct = tools(core);
  const shell = process.platform === "win32" ? "powershell" : "bash";
  const location = await direct[shell].call({ command: "pwd" });
  assert.ok(location.output.includes(join(home, "workspace")), location.output);
  const path = "计划.md";
  const worker = await direct.create_task.call({
    title: "起草",
    goal: "整理计划",
    auto: false,
    capability: { workspace: "write" },
  });
  const assigned = tools(core, { worker });
  assert.equal(assigned[shell], undefined);
  await assigned.write.call({ path, content: "第一版" });
  assert.equal((await direct.read.call({ path })).text, "第一版");
  const isolated = core.task("main", "独立任务");
  assert.equal(tools(core, { worker: isolated }).read, undefined);
  const reader = core.task("main", "检查", { access: { workspace: "read" } });
  assert.equal(tools(core, { worker: reader }).write, undefined);
  assert.deepEqual(
    core.s.all("project").map((p) => p.id),
    [defaultProjectId],
  );
  assert.equal(core.s.all("approval").length, 0);
  const next = await restart();
  const chat = next.conversations.new({ title: "第二个聊天" });
  assert.equal(chat.projectId, defaultProjectId);
  const other = tools(next, {}, chat.id);
  assert.equal((await other.read.call({ path })).text, "第一版");
  await assert.rejects(other.read.call({ path: "../suo.sqlite" }));
  next.conversations.change("main", { permission: "plan" });
  assert.equal(tools(next).write, undefined);
});

test("shared quota counts UTF-8 growth, nested and hidden files, and permits shrinking", async (ctx) => {
  const { core, home } = fixture(ctx);
  const directory = join(home, "workspace");
  const nested = join(directory, "nested");
  mkdirSync(nested);
  const filler = join(nested, ".data");
  writeFileSync(filler, Buffer.alloc(1024 * 1024 - 4));
  symlinkSync(home, join(directory, "alias"), "dir");
  const direct = tools(core);
  const path = "note.txt";
  await direct.write.call({ path, content: "梭" });
  await configure(core, { quotaMB: 1 });
  await direct.edit.call({
    path,
    edits: [{ oldText: "梭", newText: "梭!" }],
  });
  await assert.rejects(
    direct.edit.call({
      path,
      edits: [{ oldText: "!", newText: "!!" }],
    }),
    /space quota/i,
  );
  await assert.rejects(
    direct.write.call({
      path,
      content: "梭梭",
    }),
    /space quota/i,
  );
  assert.equal(readFileSync(join(directory, path), "utf8"), "梭!");
  writeFileSync(filler, Buffer.alloc(1024 * 1024));
  await direct.write.call({ path, content: "a" });
  await assert.rejects(
    direct.write.call({ path: "over", content: "x" }),
    /space quota/i,
  );
  assert.equal(existsSync(join(directory, "over")), false);
  writeFileSync(filler, Buffer.alloc(1024 * 1024 - 2));
  const attempts = await Promise.allSettled(
    ["one", "two"].map((name) =>
      tools(core).write.call({ path: name, content: "x" }),
    ),
  );
  assert.equal(
    attempts.filter((result) => result.status === "fulfilled").length,
    1,
  );
});

test("changing location keeps old files and revokes outstanding grants even after switching back", async (ctx) => {
  const { core, home, restart } = fixture(ctx);
  const directory = join(outside(ctx), "工作 文件");
  const original = tools(core);
  const worker = core.task("main", "起草", { access: { workspace: "write" } });
  const path = "draft.txt";
  await original.write.call({ path, content: "旧目录" });
  await configure(core, { directory: directory });
  await assert.rejects(original.read.call({ path }), /authorization changed/);
  assert.equal(tools(core, { worker }).write, undefined);
  assert.equal(existsSync(join(directory, path)), false);
  await tools(core).write.call({ path, content: "新目录" });
  const next = await restart();
  assert.equal((await tools(next).read.call({ path })).text, "新目录");
  renameSync(directory, directory + "-moved");
  mkdirSync(directory);
  await assert.rejects(
    tools(next).write.call({ path, content: "替换" }),
    /directory changed/i,
  );
  await configure(next, { directory: "" });
  assert.equal(
    next.s.need(defaultProjectId).directory,
    join(home, "workspace"),
  );
  assert.equal((await tools(next).read.call({ path })).text, "旧目录");
  assert.throws(() => next.controlTask(worker.id, "start"), /authorization/);
});

test("directory aliases share one binding and only built-in workspace cleanup runs automatically", async (ctx) => {
  const { core, home } = fixture(ctx);
  const base = outside(ctx);
  const alias = join(base, "alias");
  const builtIn = join(home, "workspace");
  const binding = core.s.need(defaultProjectId).binding;
  symlinkSync(builtIn, alias, "dir");
  await configure(core, { directory: alias });
  assert.equal(core.s.need(defaultProjectId).binding, binding);
  const direct = tools(core);
  await direct.write.call({ path: "old", content: "x" });
  await direct.bash.call({ command: `rm '${alias}/old'` });
  assert.equal(existsSync(join(builtIn, "old")), false);
  const custom = join(base, "custom");
  const linked = join(base, "linked");
  mkdirSync(custom);
  symlinkSync(custom, linked, "dir");
  await configure(core, { directory: linked });
  const project = core.s.need(defaultProjectId);
  assert.equal(project.directory, custom);
  await configure(core, { directory: custom });
  assert.equal(core.s.need(defaultProjectId).binding, project.binding);
  const mounted = tools(core);
  await mounted.write.call({ path: "old", content: "x" });
  assert.equal(readFileSync(join(custom, "old"), "utf8"), "x");
  const pending = mounted.bash.call({ command: `rm '${linked}/old'` });
  const [row] = core.s.byStatus("approval", "pending");
  assert.equal(row.details.persistent, true);
  await core.decide(row.id, false, row.hash, row.revision);
  await assert.rejects(pending);
  assert.equal(existsSync(join(custom, "old")), true);
  core.conversations.change("main", { permission: "ask" });
  const approved = tools(core).write.call({ path: "new", content: "ok" });
  const [request] = core.s.byStatus("approval", "pending");
  await core.decide(request.id, true, request.hash, request.revision, { scope: "session" });
  await approved;
  await configure(core, { directory: linked });
  await tools(core).write.call({ path: join(custom, "later"), content: "ok" });
  assert.equal(readFileSync(join(linked, "later"), "utf8"), "ok");
});

test("settings reject invalid quotas and conflicting directories before changing the workspace", async (ctx) => {
  const { core, home } = fixture(ctx);
  const base = outside(ctx);
  const directory = join(base, "project");
  const alias = join(base, "alias");
  const custom = join(base, "custom");
  mkdirSync(directory);
  symlinkSync(directory, alias, "dir");
  for (const quota of [
    "",
    "1",
    0,
    -1,
    1.5,
    Number.NaN,
    Number.MAX_SAFE_INTEGER,
  ]) {
    await assert.rejects(
      configure(core, {
        quotaMB: quota,
        directory: custom,
      }),
      /space quota/i,
    );
  }
  assert.equal(existsSync(custom), false);
  const { id } = await action(core, "main", "project.add", { title: "项目" });
  const bind = (path: string) =>
    action(core, "main", "project.bind", {
      id,
      confirmed: true,
      directory: path,
    });
  await bind(directory);
  const projectChat = core.conversations.new({ projectId: id }).id;
  for (const path of [
    home,
    join(home, "memory"),
    "relative",
    alias,
    directory,
    base,
    join(directory, "sub"),
  ])
    await assert.rejects(configure(core, { directory: path }));
  assert.equal(
    core.s.need(defaultProjectId).directory,
    join(home, "workspace"),
  );
  await configure(core, { directory: custom });
  await assert.rejects(bind(custom), /default project/);
  const path = "draft.txt";
  await tools(core, {}, projectChat).write.call({ path, content: "项目" });
  assert.equal(readFileSync(join(directory, path), "utf8"), "项目");
  await action(core, "main", "project.unbind", { id });
  await tools(core).write.call({ path, content: "默认" });
  assert.equal(readFileSync(join(custom, path), "utf8"), "默认");
});

test("the default project shares its memory only with its own chats and isolates file copies", async (ctx) => {
  const { core, home } = fixture(ctx);
  const sibling = core.conversations.new({});
  const other = await action(core, "main", "project.add", {
    title: "其他项目",
    directory: outside(ctx),
    confirmed: true,
  });
  const separate = core.conversations.new({ projectId: other.id });
  const memory = core.memory.add("main", {
    scope: "project",
    content: "先核对日期",
    key: "约定",
  });
  assert.equal(core.memory.get(sibling.id, memory.id).content, "先核对日期");
  assert.throws(() => core.memory.get(separate.id, memory.id));
  const current = await tools(core).project_get.call({ id: defaultProjectId });
  assert.equal(current.current, true);
  assert.equal(current.title, "默认项目");
  assert.equal(current.directory, join(home, "workspace"));
  const copy = await core.conversations.create({ workspaceMode: "isolated" });
  assert.equal(core.memory.get(copy.id, memory.id).content, "先核对日期");
  const isolated = tools(core, {}, copy.id);
  assert.equal(isolated.workspace_request, undefined);
  await isolated.write.call({ path: "private.txt", content: "draft" });
  assert.equal(existsSync(join(home, "workspace", "private.txt")), false);
  const child = core.conversations.new({ forkFrom: {conversationId:separate.id} });
  assert.equal(child.projectId, other.id);
  const start = core.s.add(separate.id, "assistant", "开始");
  const fork = core.conversations.new({
    forkFrom: { conversationId: separate.id, throughSeq: start.seq },
  });
  assert.equal(fork.projectId, other.id);
});

test("moving the default project retires old snapshots, checks, program rules and persistent permissions", async (ctx) => {
  const { core } = fixture(ctx);
  const id = defaultProjectId;
  await assert.rejects(action(core, "main", "project.unbind", { id }));
  await configure(core, {
    check: "test -f data",
    programs: [{ glob: "cat", level: "ask" }],
  });
  core.conversations.change("main", { permission: "ask" });
  const write = tools(core).write.call({ path: "data", content: "draft" });
  const [approval] = core.s.byStatus("approval", "pending");
  await core.decide(approval.id, true, approval.hash, approval.revision, {
    scope: "project",
  });
  await write;
  const snap = await action(core, "main", "project.snapshot", { id });
  assert.equal(core.snapshot().norms.length, 1);
  assert.equal(core.snapshot().snapshots[0].id, snap.id);
  await configure(core, { quotaMB: 100 });
  assert.equal(core.snapshot().norms.length, 1);
  await configure(core, { directory: outside(ctx) });
  const current = core.snapshot();
  assert.deepEqual(current.norms, []);
  assert.deepEqual(current.snapshots, []);
  assert.equal(current.projects[0].check, "");
  assert.deepEqual(current.projects[0].programs, []);
  await assert.rejects(
    action(core, "main", "snapshot.restore", { id: snap.id, confirmed: true }),
    /authorization changed/,
  );
  assert.equal(core.s.need("main").projectId, id);
});

test("project commands show and configure the same default project as the Web settings", async (ctx) => {
  const { core, home } = fixture(ctx);
  const directory = join(outside(ctx), "文档 资料");
  const command = `/project default directory "${directory}"`;
  assert.match((await slash(core, "main", "/project list")).text, /默认项目/);
  const preview = await slash(core, "main", command);
  assert.ok("confirm" in preview && preview.confirm);
  assert.equal(
    core.s.need(defaultProjectId).directory,
    join(home, "workspace"),
  );
  await slash(core, "main", command, true);
  await slash(core, "main", "/project default quota 20");
  const current = await slash(core, "main", "/project default");
  assert.ok(current.text.includes(directory));
  assert.match(current.text, /20 MB/);
  const opened = await slash(core, "main", "/project open 默认项目");
  assert.ok("open" in opened && opened.open);
  assert.equal(core.s.need(opened.open).projectId, defaultProjectId);
});
