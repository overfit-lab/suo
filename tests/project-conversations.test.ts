import assert from "node:assert/strict";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { action } from "../packages/core/commands.ts";
import { registry } from "../packages/tools/index.ts";
import { uid } from "../packages/storage/index.ts";
import { fixture, idle, input } from "./fixture.ts";
import { backend, reply, type Payload } from "./chatStream.ts";

function folder(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "suo-project-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

async function setup(t: TestContext) {
  const ctx = fixture(t);
  const { core } = ctx;
  const directory = folder(t);
  const { id } = await action(core, "main", "project.add", {
    title: "示例项目",
  });
  const bind = () =>
    action(core, "main", "project.bind", { id, directory, confirmed: true });
  const { projectChat } = await bind();
  const tools = (chat = "main") =>
    registry(core, chat, uid(), AbortSignal.timeout(10000));
  const dispatch = (goal: string) =>
    tools().task_create.call({
      title: goal,
      goal,
      projectId: id,
      access: { workspace: "shell" },
    });
  return { ...ctx, directory, id, projectChat, tools, bind, dispatch };
}

test("Pi completes a real JS, file and shell sequence in the main conversation without dispatch", async (t) => {
  const { core, home } = fixture(t);
  core.s.patch("main", { backend });
  core.runtime.setKey("opencode-go", "fixture");
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
  });
  const requests: Payload[] = [];
  globalThis.fetch = async (url, init) => {
    const request = (await new Request(url, init).json()) as Payload;
    requests.push(request);
    if (requests.length === 1)
      return reply([
        {
          name: "code_mode",
          args: {
            code: `
      await tools.write({path:'sum.txt',content:String(12+15)});
      return (await tools.bash({command:'cat sum.txt'})).output;`,
          },
        },
      ]);
    return reply("结果为 27");
  };
  core.submit("main", input("计算并核对结果"), "web");
  await idle(core);
  assert.equal(readFileSync(join(home, "workspace", "sum.txt"), "utf8"), "27");
  assert.match(requests[1].messages.at(-1)!.content, /27/);
  assert.equal(core.s.all("task").length, 0);
});

test("main retains its workspace and can inspect every connected project, while only the project conversation edits it", async (t) => {
  const { core, tools, id, directory, projectChat, bind, restart, home } =
    await setup(t);
  assert.notEqual(projectChat, "main");
  assert.equal((await bind()).projectChat, projectChat);
  const other = await action(core, "main", "project.add", { title: "第二个" });
  const second = await action(core, "main", "project.bind", {
    id: other.id,
    confirmed: true,
    directory: folder(t),
  });
  assert.notEqual(second.projectChat, projectChat);
  core.chats.change("main", { permission: "full" });
  const main = tools();
  assert.equal((await main.project_list.call({})).length, 2);
  await main.write.call({ path: "draft.txt", content: "我的草稿" });
  assert.equal(
    readFileSync(join(home, "workspace", "draft.txt"), "utf8"),
    "我的草稿",
  );
  await assert.rejects(
    main.bash.call({ command: `echo bad > '${directory}/bad'` }),
    /目标项目/,
  );
  await assert.rejects(
    main.bash.call({
      command: `node -e "require('node:fs').writeFileSync('${directory}/bad','bad')"`,
    }),
    /目标项目/,
  );
  await tools(projectChat).write.call({ path: "answer", content: "42" });
  const mounted = await main.workspace_request.call({
    projectId: id,
    reason: "检查",
    access: "shell",
  });
  assert.equal(mounted.access, "read");
  assert.equal(mounted.projectChat, projectChat);
  assert.equal((await main.bash.call({ command: "cat answer" })).output, "42");
  await assert.rejects(
    main.code_mode.call({ code: `return tools.bash({command:'touch bad'})` }),
    /项目对话/,
  );
  assert.equal(existsSync(join(directory, "bad")), false);
  await main.workspace_request.call({ reason: "回到默认工作区整理笔记" });
  await main.write.call({ path: "notes.txt", content: "42" });
  assert.equal(
    readFileSync(join(home, "workspace", "notes.txt"), "utf8"),
    "42",
  );
  assert.equal(existsSync(join(directory, "notes.txt")), false);
  const linked = core.chats.new({ projectId: id });
  const linkedTools = tools(linked.id);
  assert.equal((await linkedTools.read.call({ path: "answer" })).text, "42");
  assert.equal(linkedTools.write, undefined);
  await assert.rejects(
    linkedTools.workspace_request.call({ projectId: other.id, reason: "检查" }),
  );
  assert.throws(() => core.chats.change(projectChat, { projectId: other.id }));
  assert.throws(() => core.chats.remove(projectChat));
  const next = await restart();
  assert.equal(next.s.need(id).projectChat, projectChat);
  assert.equal(next.s.all("chat").length, 4);
});

test("a project handoff uses its conversation, history, chosen assistant, files and permissions, then returns one result", async (t) => {
  const { core, tools, directory, id, projectChat } = await setup(t);
  const source = core.chats.file("main", "amount.txt", Buffer.from("17"));
  core.chats.change(projectChat, { backend, permission: "ask" });
  core.chats.change("main", { permission: "full" });
  core.s.add(projectChat, "assistant", "前次决定是十进制");
  core.s.add("main", "assistant", "别的对话中的私密内容");
  const task = await tools().task_create.call({
    title: "整理",
    goal: "计算",
    access: { workspace: "write" },
    projectId: id,
    files: [source.id],
  });
  assert.equal(task.targetChat, projectChat);
  core.runtime.run = async (req) => {
    if (req.context.reports) return "主对话收到汇报";
    assert.equal(req.context.chat, projectChat);
    assert.equal(req.backend, backend);
    assert.match(JSON.stringify(req.context.history), /前次决定/);
    assert.doesNotMatch(JSON.stringify(req.context), /私密内容/);
    const file = req.context.files![0];
    const content = (await req.tools.artifact_get.call({ id: file.id }))
      .content;
    await req.tools.code_mode.call({
      code: `await tools.write({path:'answer',content:'${content}'})`,
    });
    await req.tools.artifact_create.call({ title: "answer.txt", content });
    return "写入完成";
  };
  core.drain();
  await t.waitFor(() =>
    assert.ok(
      core.s.byStatus("approval", "pending").length ||
        core.s.need(task.id).error,
    ),
  );
  assert.ifError(core.s.need(task.id).error);
  const [approval] = core.s.byStatus("approval", "pending", projectChat);
  assert.equal(approval.details.taskId, task.id);
  assert.equal(existsSync(join(directory, "answer")), false);
  await core.decide(approval.id, true, approval.hash, approval.revision);
  await idle(core);
  const done = core.s.need(task.id);
  assert.equal(done.status, "completed", done.error);
  assert.equal(core.chats.readFile(done.artifacts[0], "main"), "17");
  assert.equal(readFileSync(join(directory, "answer"), "utf8"), "17");
  assert.deepEqual(
    core.s
      .messages(projectChat)
      .slice(-2)
      .map((m) => m.text),
    ["计算", "写入完成"],
  );
  assert.equal(
    core.s.all("operation", projectChat).filter((o) => o.title === "write")
      .length,
    1,
  );
  await core.poll();
  await idle(core);
  assert.equal(core.s.messages("main").at(-1)?.text, "主对话收到汇报");
});

test("project handoffs queue behind one another and leave main available", async (t) => {
  const { core, dispatch, projectChat } = await setup(t);
  const first = await dispatch("甲");
  const second = await dispatch("乙");
  const release = Promise.withResolvers<void>();
  const calls: string[] = [];
  core.runtime.run = async (req) => {
    calls.push(req.input);
    if (req.input === "甲") await release.promise;
    if (req.input === "乙")
      assert.match(JSON.stringify(req.context.history), /已处理甲/);
    return "已处理" + req.input;
  };
  try {
    core.drain();
    core.submit("main", input("你好"), "web");
    await t.waitFor(() =>
      assert.equal(core.s.messages("main").at(-1)?.text, "已处理你好"),
    );
    assert.equal(core.s.need(first.id).status, "running");
    assert.equal(core.s.need(second.id).status, "queued");
  } finally {
    release.resolve();
  }
  await t.waitFor(() =>
    assert.equal(core.s.need(second.id).status, "completed"),
  );
  assert.deepEqual(calls, ["甲", "你好", "乙"]);
  assert.equal(core.s.messages(projectChat).at(-1)?.text, "已处理乙");
});

test("Plan can query a connected project and cannot grant edits or dispatch them", async (t) => {
  const { core, tools, directory, id } = await setup(t);
  writeFileSync(join(directory, "note"), "ok");
  core.chats.change("main", { permission: "plan" });
  const plan = tools();
  await plan.workspace_request.call({ projectId: id, reason: "查看" });
  assert.equal((await plan.read.call({ path: "note" })).text, "ok");
  await assert.rejects(plan.bash.call({ command: "touch bad" }));
  await assert.rejects(
    plan.workspace_request.call({ directory: folder(t), reason: "其他" }),
  );
  assert.equal(plan.task_create, undefined);
  assert.equal(plan.write, undefined);
  assert.equal(core.s.all("approval").length, 0);
});

test("unbinding a project invalidates queued edits and live approvals", async (t) => {
  const { core, dispatch, projectChat, id, directory } = await setup(t);
  core.chats.change(projectChat, { permission: "ask" });
  const first = await dispatch("甲");
  const second = await dispatch("乙");
  core.runtime.run = async ({ tools }) => {
    await tools.write.call({ path: "bad", content: "bad" });
    return "完成";
  };
  core.drain();
  await t.waitFor(() =>
    assert.equal(core.s.byStatus("approval", "pending").length, 1),
  );
  const [approval] = core.s.byStatus("approval", "pending");
  await action(core, "main", "project.unbind", { id });
  await core.decide(approval.id, true, approval.hash, approval.revision);
  await idle(core);
  for (const task of [first, second])
    assert.equal(core.s.need(task.id).status, "failed");
  assert.equal(existsSync(join(directory, "bad")), false);
});

test("binding a directory during approval routes the original task to the new project conversation", async (t) => {
  const { core } = fixture(t);
  const directory = folder(t);
  const main = registry(core, "main", uid(), AbortSignal.timeout(8000));
  const task = await main.task_create.call({
    title: "整理",
    goal: "新建笔记",
    directory,
    access: { workspace: "write" },
  });
  core.runtime.run = async ({ tools, context }) => {
    assert.equal(context.chat, core.s.all("project")[0].projectChat);
    await tools.write.call({ path: "note", content: "已处理" });
    return "处理完成";
  };
  core.drain();
  const [approval] = core.s.byStatus("approval", "pending");
  await core.decide(approval.id, true, approval.hash, approval.revision, {
    bind: true,
  });
  await idle(core);
  const done = core.s.need(task.id);
  assert.equal(done.status, "completed", done.error);
  assert.equal(done.targetChat, core.s.all("project")[0].projectChat);
  assert.equal(readFileSync(join(directory, "note"), "utf8"), "已处理");
});

test("an originating conversation in Ask still controls the project write and can revoke it before approval", async (t) => {
  const { core, directory, dispatch, projectChat } = await setup(t);
  core.chats.change("main", { permission: "ask" });
  core.chats.change(projectChat, { permission: "full" });
  core.runtime.run = async ({ tools }) => {
    await tools.write.call({ path: "note", content: "已处理" });
    return "处理完成";
  };
  const task = await dispatch("新建笔记");
  core.drain();
  await t.waitFor(() =>
    assert.equal(core.s.byStatus("approval", "pending").length, 1),
  );
  const [approval] = core.s.byStatus("approval", "pending");
  assert.equal(approval.originChat, "main");
  core.chats.change("main", { permission: "plan" });
  await core.decide(approval.id, true, approval.hash, approval.revision);
  await idle(core);
  assert.equal(core.s.need(task.id).status, "failed");
  assert.equal(existsSync(join(directory, "note")), false);
});
