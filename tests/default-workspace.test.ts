import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { action } from "../packages/core/commands.ts";
import type { Suo } from "../packages/core/index.ts";
import { registry, type ToolScope } from "../packages/tools/index.ts";
import { uid } from "../packages/storage/index.ts";
import { fixture } from "./fixture.ts";

function outside(ctx: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "suo-folder-"));
  ctx.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

function tools(core: Suo, scope?: ToolScope, chat = "main") {
  return registry(core, chat, uid(), AbortSignal.timeout(8000), scope);
}

function configure(core: Suo, values: Record<string, string>) {
  return action(core, "main", "config", { values });
}

test("chats share a persistent file workspace while tasks receive only their requested access", async (ctx) => {
  const { core, home, restart } = fixture(ctx);
  assert.equal(core.s.prefs()["workspace.directory"], join(home, "workspace"));
  assert.equal(core.s.prefs()["workspace.quotaMB"], "1024");
  const direct = tools(core);
  assert.equal(
    (await direct.bash.call({ command: "pwd" })).output.trim(),
    join(home, "workspace"),
  );
  const path = "计划.md";
  const worker = await direct.task_create.call({
    title: "起草",
    goal: "整理计划",
    auto: false,
    access: { workspace: "write" },
  });
  const assigned = tools(core, { worker });
  assert.equal(assigned.bash, undefined);
  await assigned.write.call({ path, content: "第一版" });
  assert.equal((await direct.read.call({ path })).text, "第一版");
  const isolated = core.task("main", "独立任务");
  assert.equal(tools(core, { worker: isolated }).read, undefined);
  const reader = core.task("main", "检查", { access: { workspace: "read" } });
  assert.equal(tools(core, { worker: reader }).write, undefined);
  assert.equal(core.s.all("project").length, 0);
  assert.equal(core.s.all("approval").length, 0);
  const next = await restart();
  const chat = next.chats.new({ title: "第二个聊天" });
  const other = tools(next, {}, chat.id);
  assert.equal((await other.read.call({ path })).text, "第一版");
  await assert.rejects(other.read.call({ path: "../suo.sqlite" }));
  next.chats.change("main", { permission: "plan" });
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
  const initial = await direct.write.call({ path, content: "梭" });
  await configure(core, { "workspace.quotaMB": "1" });
  const full = await direct.edit.call({
    path,
    hash: initial.hash,
    oldText: "梭",
    newText: "梭!",
  });
  await assert.rejects(
    direct.edit.call({
      path,
      hash: full.hash,
      oldText: "!",
      newText: "!!",
    }),
    /空间配额/,
  );
  await assert.rejects(
    direct.write.call({
      path,
      hash: full.hash,
      content: "梭梭",
    }),
    /空间配额/,
  );
  assert.equal(readFileSync(join(directory, path), "utf8"), "梭!");
  writeFileSync(filler, Buffer.alloc(1024 * 1024));
  await direct.write.call({ path, hash: full.hash, content: "a" });
  await assert.rejects(
    direct.write.call({ path: "over", content: "x" }),
    /空间配额/,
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
  await configure(core, { "workspace.directory": directory });
  await assert.rejects(original.read.call({ path }), /工作区已变化/);
  assert.equal(tools(core, { worker }).write, undefined);
  assert.equal(existsSync(join(directory, path)), false);
  await tools(core).write.call({ path, content: "新目录" });
  const next = await restart();
  assert.equal((await tools(next).read.call({ path })).text, "新目录");
  renameSync(directory, directory + "-moved");
  mkdirSync(directory);
  await assert.rejects(
    tools(next).write.call({ path, content: "替换" }),
    /工作区已变化/,
  );
  await configure(next, { "workspace.directory": "" });
  assert.equal(next.s.prefs()["workspace.directory"], join(home, "workspace"));
  assert.equal((await tools(next).read.call({ path })).text, "旧目录");
  assert.throws(() => next.controlTask(worker.id, "start"), /授权已失效/);
});

test("settings reject invalid quotas and conflicting directories before changing the workspace", async (ctx) => {
  const { core, home } = fixture(ctx);
  const base = outside(ctx);
  const directory = join(base, "project");
  const alias = join(base, "alias");
  const custom = join(base, "custom");
  mkdirSync(directory);
  symlinkSync(directory, alias, "dir");
  for (const quota of ["", "0", "-1", "1.5", "NaN", "9007199254740991"]) {
    await assert.rejects(
      configure(core, {
        "workspace.quotaMB": quota,
        "workspace.directory": custom,
      }),
      /空间配额/,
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
  const { projectChat } = await bind(directory);
  for (const path of [
    home,
    join(home, "memory"),
    "relative",
    alias,
    directory,
    base,
    join(directory, "sub"),
  ])
    await assert.rejects(configure(core, { "workspace.directory": path }));
  assert.equal(core.s.prefs()["workspace.directory"], join(home, "workspace"));
  await configure(core, { "workspace.directory": custom });
  await assert.rejects(bind(custom), /默认工作区/);
  const path = "draft.txt";
  await tools(core, {}, projectChat).write.call({ path, content: "项目" });
  assert.equal(readFileSync(join(directory, path), "utf8"), "项目");
  await action(core, "main", "project.unbind", { id });
  await tools(core).write.call({ path, content: "默认" });
  assert.equal(readFileSync(join(custom, path), "utf8"), "默认");
});
