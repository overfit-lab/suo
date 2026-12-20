import { defaultProjectId } from "../packages/contracts/project.ts";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { readProfile, writeProfile } from "../packages/storage/profile.ts";
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { fixture, input } from "./fixture.ts";
import { action } from "../packages/core/commands.ts";
import { backend, reply, failure, type Payload } from "./chatStream.ts";

function conversation(ctx: TestContext) {
  const { core: initial, restart } = fixture(ctx);
  let core = initial;
  core.runtime.setKey("opencode-go", "fixture");
  core.s.patch("main", { backend, effort: "high" });
  const requests: Payload[] = [];
  const original = globalThis.fetch;
  ctx.after(() => {
    globalThis.fetch = original;
  });
  async function send(text: string, ...answers: Response[]) {
    globalThis.fetch = async (url, init) => {
      const body = (await new Request(url, init).json()) as Payload;
      if (!body.tools?.length) return reply("前情摘要");
      requests.push(body);
      return answers.shift() ?? reply("收到");
    };
    const { messageId } = core.chats.send("main", input(text));
    await core.turn(core.s.msg(messageId));
    assert.equal(core.s.msg(messageId).status, "done");
    return requests.at(-1)!;
  }
  return {
    get core() {
      return core;
    },
    requests,
    send,
    reopen: async () => {
      core = await restart();
      return core;
    },
  };
}

test("approval settings stay outside model messages and preserve the conversation prefix", async (ctx) => {
  const { core, send } = conversation(ctx);
  let previous = await send("记下代号青梨");
  for (const permission of ["ask", "full", "auto"]) {
    core.chats.change("main", { permission });
    const next = await send("继续");
    assert.deepEqual(next.tools, previous.tools);
    assert.deepEqual(
      next.messages.slice(0, previous.messages.length),
      previous.messages,
    );
    assert.doesNotMatch(
      JSON.stringify(next.messages),
      /当前权限|系统审批|Full Access|\bAsk\b|\bAuto\b/,
    );
    previous = next;
  }
});

test("model-facing chat, task and history queries expose useful data without execution records", async (ctx) => {
  const { core, send } = conversation(ctx);
  core.chats.change("main", { permission: "auto" });
  await send("请记下代号青橙", reply("确认代号青橙"));
  const answer = core.s.messages("main").at(-1)!;
  const task = core.task("main", "整理草稿", {
    access: { workspace: "write" },
  });
  const response = await send(
    "查询这次任务和代号",
    reply([
      {
        name: "tool_search",
        args: { query: "chat_get,task_list,message_get,agent_status" },
      },
    ]),
    reply([
      { name: "chat_get", args: { id: "main" } },
      { name: "agent_status", args: { id: task.id } },
      { name: "task_get", args: { id: task.id } },
      { name: "task_list" },
      { name: "history_search", args: { query: "确认代号青橙" } },
      { name: "message_get", args: { id: answer.id } },
      { name: "status_get" },
    ]),
    reply("查完了"),
  );
  const [, ...results] = response.messages
    .filter((row) => row.role === "tool")
    .map((row) => JSON.parse(row.content));
  assert.equal(results[0].id, "main");
  for (const result of [results[1], results[2], results[3][0]]) {
    assert.equal(result.id, task.id);
    assert.equal(result.status, task.status);
    assert.equal(result.goal, task.goal);
  }
  assert.equal(results[4][0].text, answer.text);
  assert.equal(results[5].text, answer.text);
  assert.ok(results[6].tools.includes("agent_status"));
  assert.doesNotMatch(
    JSON.stringify(results),
    /"(permission|agentRevision|permissionRevision|runId|binding|backend|meta)":/,
  );
});

test("quota updates stay out of model context without changing the prefix", async (ctx) => {
  const { core, send } = conversation(ctx);
  const first = await send("整理工作区");
  await action(core, "main", "project.configure", {
    id: defaultProjectId,
    quotaMB: 23,
  });
  const next = await send("现在的配额是多少？");
  assert.deepEqual(next.tools, first.tools);
  assert.deepEqual(
    next.messages.slice(0, first.messages.length),
    first.messages,
  );
  assert.doesNotMatch(next.messages.at(-1)!.content, /quotaMB/);
});

test("ordinary project wording and short follow-ups retain the earlier decision as real conversation turns", async (ctx) => {
  const { core, send } = conversation(ctx);
  await send("演示版用青梨这个代号。", reply("好，代号是青梨。"));
  for (const question of [
    "给这个项目开个先导会，讨论演示版。",
    "沿用刚才的代号。",
    "这个项目的 README 里，演示版该写成什么？",
    "继续",
  ]) {
    const { messages } = await send(question);
    assert.equal(core.s.all("topic").length, 0);
    assert.deepEqual(
      messages.slice(0, 3).map((m) => m.role),
      ["system", "user", "assistant"],
    );
    assert.match(messages[1].content, /演示版用青梨/);
    assert.equal(messages[2].content, "好，代号是青梨。");
    assert.doesNotMatch(messages.at(-1)!.content, /青梨/);
    assert.ok(messages.at(-1)!.content.endsWith(question));
  }
});

test("automatic project labels keep the conversation continuous, explicit isolation stays scoped", async (ctx) => {
  const { core, send } = conversation(ctx);
  await send("前面定下的代号是青梨。");
  await send("项目 A，安排周三交付");
  const { messages } = await send("项目 B，沿用前面的代号");
  assert.match(JSON.stringify(messages), /青梨/);
  core.chats.change("main", { fixed: true });
  const focused = await send("继续");
  assert.doesNotMatch(JSON.stringify(focused.messages), /青梨|周三交付/);
  assert.match(JSON.stringify(focused.messages), /沿用前面的代号/);
});

test("prior actions survive restart as bounded receipts without raw arguments, and disappear on rewind", async (ctx) => {
  const { reopen, send } = conversation(ctx);
  await send(
    "做份表格",
    reply([
      {
        name: "artifact_create",
        args: { title: "表格.csv", content: "private-payload-512" },
      },
    ]),
    reply("已准备好。"),
  );
  const core = await reopen();
  const file = core.s.all("file")[0];
  const follow = await send("刚做了什么？");
  const text = JSON.stringify(follow.messages.slice(1));
  assert.match(text, /artifact_create/);
  assert.ok(text.includes(file.id));
  assert.doesNotMatch(text, /private-payload-512/);
  const rows = core.s.messages("main");
  core.chats.rewind("main", {
    mode: "rewind",
    messageId: rows[0].id,
    lastMessageId: rows.at(-1)!.id,
    clientMessageId: "start-over",
  });
  const fresh = await send("现在呢？");
  assert.doesNotMatch(
    JSON.stringify(fresh.messages.slice(1)),
    /artifact_create|已准备好/,
  );
});

test("history, automation and chat notices never become elevated instructions", async (ctx) => {
  const { core, send } = conversation(ctx);
  core.s.add("main", "system", "外部通知X");
  core.s.add("main", "user", "自动任务Y", {}, "automation");
  const { messages } = await send("早上好");
  assert.equal(messages.filter((m) => m.role === "system").length, 1);
  assert.doesNotMatch(messages[0].content, /外部通知X|自动任务Y/);
  const records = JSON.stringify(messages.slice(1));
  assert.match(records, /外部通知X/);
  assert.match(records, /Automation event.*自动任务Y/);
});

test("compacting live work keeps one current request, earlier summary and matched tool results", async (ctx) => {
  const { send } = conversation(ctx);
  await send("要记得周三", reply("好的，周三。"));
  const { messages } = await send(
    "先查时间",
    reply([{ name: "time_get" }]),
    failure(),
    reply("查完了"),
  );
  assert.equal(
    messages.filter((m) => m.role === "user" && m.content.includes("先查时间"))
      .length,
    1,
  );
  assert.equal(messages.filter((m) => m.role === "tool").length, 1);
  assert.match(JSON.stringify(messages), /前情摘要/);
  assert.doesNotMatch(JSON.stringify(messages), /要记得周三/);
});

test("persona is stable across turns while memory, rule output and the current request remain contextual", async (ctx) => {
  const { core, send } = conversation(ctx);
  const { s } = core;
  s.patch("preferences", {
    values: { ...s.prefs(), persona: "小桐", style: "回答时先给数字" },
  });
  const memory = core.memory.add("main", { title: "蓝色水杯" });
  core.tree.save("main", "资料", {
    phase: "context",
    on: "message",
    root: { type: "inject", template: "示例说明684" },
  });
  const first = await send("看一下");
  assert.match(first.messages[0].content, /小桐/);
  assert.match(first.messages[0].content, /回答时先给数字/);
  assert.doesNotMatch(first.messages[0].content, /蓝色水杯|示例说明684|看一下/);
  assert.match(first.messages[1].content, /蓝色水杯/);
  assert.match(first.messages[1].content, /示例说明684/);
  core.memory.change("main", "forget", { id: memory.id });
  const next = await send("那现在呢");
  assert.equal(next.messages[0].content, first.messages[0].content);
  assert.doesNotMatch(JSON.stringify(next.messages), /蓝色水杯/);
});

test("read-only and limited turns only advertise operations available on this request", async (ctx) => {
  const { core, send, requests } = conversation(ctx);
  const interactive = await send("你好");
  const names = (p: Payload) => p.tools!.map((t) => t.function.name);
  for (const name of [
    "memory_propose",
    "project_list",
    "task_get",
    "tree_get",
    "topic_update",
  ])
    assert.ok(names(interactive).includes(name));
  core.chats.change("main", { permission: "plan" });
  const plan = await send("请帮忙看看");
  assert.doesNotMatch(
    JSON.stringify(plan.messages),
    /当前权限|\bPlan\b|系统审批/,
  );
  for (const name of ["memory_propose", "task_create", "tree_evolve"]) {
    assert.ok(!names(plan).includes(name));
    assert.ok(!plan.messages[0].content.includes(name));
  }
  core.chats.change("main", { permission: "auto" });
  const { messageId } = core.chats.send(
    "main",
    input("系统跟进事件"),
    "automation",
  );
  await core.turn(core.s.msg(messageId));
  const automated = requests.at(-1)!;
  assert.match(automated.messages[0].content, /automation event/);
  assert.match(automated.messages[0].content, /Web search is disabled/);
  assert.doesNotMatch(
    automated.messages[0].content,
    /workspace_request|web_search|memory_propose|task_create|当前权限 Auto/,
  );
  assert.ok(!names(automated).includes("task_create"));
});

test("disabled history omits earlier replies and receipts at the provider boundary", async (ctx) => {
  const { core, send } = conversation(ctx);
  await send(
    "处理纸张222",
    reply([{ name: "time_get" }]),
    reply("处理完了333"),
  );
  core.tree.toggle("history", false, core.tree.root().revision);
  const { messages } = await send("继续");
  assert.deepEqual(
    messages.map((m) => m.role),
    ["system", "user"],
  );
  assert.doesNotMatch(messages[1].content, /处理纸张222|处理完了333|time_get/);
});

test("a worker has its own instructions and can submit a text answer without creating a fake attachment", async (ctx) => {
  const { core, send, requests } = conversation(ctx);
  await send("仅限聊天的资料ABC", reply("普通回复"));
  const job = core.task("main", "算术", { goal: "计算23加19", auto: true });
  const answers = [
    reply([{ name: "result_submit", args: { summary: "结果42" } }]),
    reply("已交付"),
  ];
  globalThis.fetch = async (url, init) => {
    requests.push((await new Request(url, init).json()) as Payload);
    return answers.shift()!;
  };
  await core.background(job);
  const first = requests[1];
  assert.match(first.messages[0].content, /result_submit/);
  assert.doesNotMatch(
    JSON.stringify(first.messages),
    /仅限聊天的资料ABC|普通回复|memory_search|task_create/,
  );
  assert.equal(core.s.need(job.id).status, "completed");
  assert.equal(core.s.need(job.id).result, "结果42");
});

test("topic hints carry tasks across automatic labels while a pinned topic limits progress to its own tasks", async (ctx) => {
  const { core, send } = conversation(ctx);
  await send("项目 A，先整理文档");
  const related = await send("顺便帮我总结上面的安排");
  assert.match(JSON.stringify(related.messages), /先整理文档/);
  core.task("main", "整理纪要847");
  const next = await send("项目 B，另外准备一张表");
  assert.match(next.messages.at(-1)!.content, /整理纪要847/);
  core.chats.change("main", { fixed: true });
  assert.doesNotMatch(
    JSON.stringify((await send("进度如何？")).messages),
    /整理纪要847/,
  );
});

test("attachment pages preserve escaped text and give a usable continuation offset at the provider", async (ctx) => {
  const { core, send } = conversation(ctx);
  const text = '一行"\\\n🍐'.repeat(2800);
  const file = core.chats.file("main", "样本.txt", Buffer.from(text));
  let restored = "";
  for (let i = 0; i < 8; i++) {
    const { messages } = await send(
      "读取附件",
      reply([
        {
          name: "artifact_get",
          args: { id: file.id, offset: restored.length },
        },
      ]),
      reply("已读"),
    );
    const page = JSON.parse(messages.find((m) => m.role === "tool")!.content);
    assert.ok(page.content?.length);
    assert.ok(page.content.isWellFormed());
    restored += page.content;
    if (page.nextOffset === null) break;
    assert.equal(page.nextOffset, restored.length);
  }
  assert.equal(restored, text);
});

test("learning settings govern both tool discovery and access to previously verified skills", async (ctx) => {
  const { core, send } = conversation(ctx);
  for (const mode of ["on", "frozen", "off"]) {
    core.s.patch("preferences", {
      values: { ...core.s.prefs(), "learning.mode": mode },
    });
    const payload = await send(
      "有哪些功能？",
      reply([
        {
          name: "tool_search",
          args: { query: "skill_run,skill_learn,tree_evolve" },
        },
      ]),
      reply("好"),
    );
    const names = payload.tools!.map((t) => t.function.name);
    assert.equal(names.includes("skill_run"), mode !== "off");
    assert.equal(names.includes("skill_learn"), mode === "on");
    assert.equal(names.includes("tree_evolve"), mode === "on");
  }
});

test("history search returns completed visible messages even when many newer matches were withdrawn or queued", async (ctx) => {
  const { core, send } = conversation(ctx);
  core.s.add("main", "user", "杏花样例可见");
  for (let i = 0; i < 12; i++)
    core.s.add("main", "user", `杏花样例已撤回${i}`, { suppressed: true });
  core.s.add("main", "user", "杏花样例排队", {}, "web", "queued");
  const payload = await send(
    "找杏花样例",
    reply([{ name: "history_search", args: { query: "杏花样例" } }]),
    reply("完成"),
  );
  const result = JSON.parse(
    payload.messages.find((m) => m.role === "tool")!.content,
  );
  assert.deepEqual(
    result.map((row: { text: string }) => row.text),
    ["杏花样例可见"],
  );
});

test("profile edits reach the next request and stale updates protect local Markdown changes", async (ctx) => {
  const { core, send, reopen } = conversation(ctx);
  const { s } = core;
  const soul = writeProfile(s, "soul", {
    ...readProfile(s, "soul"),
    text: "优先校对事实",
  });
  writeProfile(s, "user", { ...readProfile(s, "user"), text: "我在学习陶艺" });
  const before = await send("你好");
  assert.match(before.messages[0].content, /优先校对事实/);
  assert.match(before.messages[0].content, /我在学习陶艺/);
  assert.doesNotMatch(before.messages[0].content, /当前权限|系统审批/);
  assert.doesNotMatch(
    JSON.stringify(core.snapshot()),
    /优先校对事实|我在学习陶艺/,
  );
  writeFileSync(join(s.home, "SOUL.md"), "先给我两种视角");
  assert.throws(
    () => writeProfile(s, "soul", { ...soul, text: "冲突改动" }),
    /别处更改/,
  );
  assert.throws(() => readProfile(s, "credentials"));
  const after = await send("继续");
  assert.match(after.messages[0].content, /先给我两种视角/);
  assert.doesNotMatch(after.messages[0].content, /优先校对事实|冲突改动/);
  const restarted = await reopen();
  assert.equal(readProfile(restarted.s, "user").text, "我在学习陶艺");
});
