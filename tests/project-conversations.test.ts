import assert from "node:assert/strict";
import {
  mkdtempSync,
  rmSync,
  writeFileSync,
  readFileSync,
  existsSync,
} from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { action } from "../packages/core/commands.ts";
import { registry } from "./tools.ts";
import { uid } from "../packages/storage/index.ts";
import { fixture, input } from "./fixture.ts";
import { testModel } from "./assistant.ts";

async function setup(t: TestContext) {
  const ctx = fixture(t);
  const { core } = ctx;
  const directory = mkdtempSync(join(tmpdir(), "suo-project-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const project = await action(core, "main", "project.add", {
    title: "写作",
    directory,
    confirmed: true,
  });
  const open = () => core.conversations.new({ projectId: project.id }).id;
  const tools = (chat: string) => registry(core, chat, uid(), t.signal);
  return { ...ctx, project, directory, open, tools };
}

test("binding a project creates no chat, each new chat keeps its project and can be archived independently", async (t) => {
  const { core, project, open, tools, directory, restart } = await setup(t);
  assert.deepEqual(
    core.s.all("conversation").map((c) => c.id),
    ["main"],
  );
  const a = open(),
    b = open();
  assert.notEqual(a, b);
  assert.throws(() => core.conversations.change(a, { projectId: null }));
  assert.throws(() => core.conversations.change(a, { projectId: project.id }));
  assert.equal(tools(a).workspace_request, undefined);
  await tools(a).write.call({ path: "a.txt", content: "draft" });
  assert.equal((await tools(b).read.call({ path: "a.txt" })).text, "draft");
  assert.equal(readFileSync(join(directory, "a.txt"), "utf8"), "draft");
  core.conversations.change(a, { archived: true });
  core.conversations.remove(a);
  const next = await restart();
  assert.equal(next.s.need(b).projectId, project.id);
  assert.equal(next.s.all("conversation").length, 2);
});

test("owner approval is scoped to a project and effect, survives restart and is revocable", async (t) => {
  const { core, open, tools, restart, project } = await setup(t);
  const chat = open();
  core.conversations.change(chat, { permission: "ask" });
  const first = tools(chat).write.call({ path: "a", content: "x" });
  const [pending] = core.s.byStatus("approval", "pending");
  assert.equal(pending.details.projectId, project.id);
  await core.decide(pending.id, true, pending.hash, pending.revision, {
    scope: "project",
  });
  await first;
  const next = await restart();
  const b = next.conversations.new({ projectId: project.id });
  next.conversations.change(b.id, { permission: "ask" });
  const mounted = registry(next, b.id, uid(), t.signal);
  await mounted.write.call({ path: "b", content: "ok" });
  const deletion = mounted.bash.call({ command: "rm b" });
  const [ask] = next.s.byStatus("approval", "pending");
  assert.equal(ask.details.effect, "delete");
  await next.decide(ask.id, false, ask.hash, ask.revision);
  await assert.rejects(deletion);
  const [norm] = next.snapshot().norms;
  await action(next, b.id, "norm.revoke", { id: norm.id });
  const last = mounted.write.call({ path: "c", content: "no" });
  const [again] = next.s.byStatus("approval", "pending");
  await next.decide(again.id, false, again.hash, again.revision);
  await assert.rejects(last);
});

test("unbinding invalidates live grants and queued tasks, program rules can deny a command", async (t) => {
  const { core, project, open, tools } = await setup(t);
  const chat = open(),
    live = tools(chat);
  await action(core, chat, "project.configure", {
    id: project.id,
    programs: [{ glob: "tou*", level: "deny" }],
  });
  await assert.rejects(live.bash.call({ command: "touch x" }), /disabled/);
  const task = core.task(chat, "write", {
    projectId: project.id,
    workspaceMode: "shared",
    auto: true,
    capability: { workspace: "write" },
  });
  await action(core, chat, "project.unbind", { id: project.id });
  await assert.rejects(live.read.call({ path: "note" }), /authorization changed/);
  assert.equal(tools(chat).write, undefined);
  await core.background(core.s.need(task.id));
  assert.equal(core.s.need(task.id).status, "failed");
});

test("manual snapshots and chat rewind restore file changes, preserving subsequent external edits", async (t) => {
  const { core, open, directory, project } = await setup(t);
  const chat = open();
  const file = join(directory, "note");
  writeFileSync(file, "initial");
  const snap = await action(core, chat, "project.snapshot", { id: project.id });
  writeFileSync(file, "external");
  await action(core, chat, "snapshot.restore", {
    id: snap.id,
    confirmed: true,
  });
  assert.equal(readFileSync(file, "utf8"), "initial");
  core.runtime.run = async ({ tools }) => {
    await tools.read.call({ path: "note" });
    await tools.write.call({ path: "note", content: "changed" });
    await tools.write.call({ path: "new", content: "added" });
    return "ok";
  };
  const { messageId } = core.conversations.send(chat, input("edit"));
  await core.turn(core.s.msg(messageId));
  const lastMessageId = core.s.messages(chat).at(-1)!.id;
  const rewind = () =>
    core.conversations.rewind(chat, {
      mode: "rewind",
      messageId,
      lastMessageId,
      clientMessageId: uid(),
    });
  writeFileSync(file, "someone else");
  await assert.rejects(rewind, /another operation/);
  assert.equal(core.s.msg(messageId).text, "edit");
  writeFileSync(file, "changed");
  await rewind();
  assert.equal(readFileSync(file, "utf8"), "initial");
  assert.equal(existsSync(join(directory, "new")), false);
});

test("a declared folder check records the first outcome and a new one on file changes", async (t) => {
  const { core, project, directory } = await setup(t);
  const now = Date.now();
  await action(core, "main", "project.configure", {
    id: project.id,
    check: process.platform === "win32" ? "[Console]::Write([IO.File]::ReadAllText('input'))" : "cat input",
  });
  async function check(offset: number, count: number) {
    await core.poll(now + offset);
    for (
      let i = 0;
      i < 200 && core.s.byStatus("check", "completed").length < count;
      i++
    )
      await wait(15);
    const rows = core.s.all("check");
    assert.equal(rows.length, count, JSON.stringify(rows));
    return rows[0].outcome;
  }
  writeFileSync(join(directory, "input"), "first");
  assert.equal(await check(0, 1), "first");
  writeFileSync(join(directory, "input"), "changed");
  assert.equal(await check(5000, 2), "changed");
});

test("an isolated chat keeps its own files across restart", async (t) => {
  const { core, open, tools, project, directory, restart } = await setup(t);
  writeFileSync(join(directory, "base"), "shared");
  const chat = await core.conversations.create({
    projectId: project.id,
    workspaceMode: "isolated",
  });
  const isolated = tools(chat.id);
  await isolated.write.call({ path: "private", content: "only here" });
  await assert.rejects(tools(open()).read.call({ path: "private" }));
  assert.equal((await isolated.read.call({ path: "base" })).text, "shared");
  const next = await restart();
  assert.equal(
    (
      await registry(next, chat.id, uid(), t.signal).read.call({
        path: "private",
      })
    ).text,
    "only here",
  );
});

test("owner, autonomous and external requests respect the project policy across tasks", async (t) => {
  const { core, project, open, tools } = await setup(t);
  const chat = open();
  const run = (source: string) => {
    const message = core.s.add(chat, "user", "test", {}, source);
    const run = core.s.put("run", { chat, messageId: message.id });
    return registry(core, chat, run.id, t.signal);
  };
  await action(core, chat, "project.configure", {
    id: project.id,
    proactive: "learn",
  });
  await run("web").write.call({ path: "a", content: "owner" });
  const autonomous = run("automation");
  assert.equal((await autonomous.read.call({ path: "a" })).text, "owner");
  await assert.rejects(autonomous.write.call({ path: "b", content: "auto" }), {
    statusCode: 403,
  });
  await action(core, chat, "project.configure", {
    id: project.id,
    proactive: "off",
  });
  assert.equal(run("automation").read, undefined);
  assert.equal(run("external").delegate, undefined);
  assert.equal(run("external").read, undefined);
  assert.ok(tools(chat).write);
});

test("rewind includes background command writes and read-only commands work in large folders", async (t) => {
  const { core, open, directory } = await setup(t);
  const chat = open();
  writeFileSync(join(directory, "large"), Buffer.alloc(9 * 1024 * 1024));
  core.runtime.run = async ({ tools }) => {
    const { output } = await tools.bash.call({ command: "wc -c large" });
    assert.match(output, /9437184/);
    assert.equal(core.s.all("inbox", chat).length, 0);
    rmSync(join(directory, "large"));
    const job = await tools.bash.call({
      command: "sleep 0.03 && echo written > result",
      background: true,
    });
    const result = await tools.process.call({ action: "wait", id: job.id });
    assert.equal(result.exitCode, 0);
    return "done";
  };
  const { messageId } = core.conversations.send(chat, input("run"));
  await core.turn(core.s.msg(messageId));
  assert.equal(readFileSync(join(directory, "result"), "utf8"), "written\n");
  const lastMessageId = core.s.messages(chat).at(-1)!.id;
  await core.conversations.rewind(chat, {
    mode: "rewind",
    messageId,
    lastMessageId,
    clientMessageId: uid(),
  });
  assert.equal(existsSync(join(directory, "result")), false);
});

test("a Life-level project rule matches via event.projectId across chats", async (t) => {
  const { core, project, open } = await setup(t);
  const chat = open(),
    peer = open();
  const spec = {
    on: "project.changed",
    root: {
      type: "nothing",
      when: { path: "event.projectId", op: "eq", value: project.id },
    },
  };
  const shared = core.tree.save("main", "shared", spec);
  assert.ok(core.tree.rules().some((r) => r.id === shared.id));
  core.tree.save(chat, "updated", spec, shared.id, shared.revision, false);
});
