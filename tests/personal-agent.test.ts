import { test } from "node:test";
import assert from "node:assert/strict";
import { fixture, input } from "./fixture.ts";
import { isSilentReply, silentReplyToken } from "../packages/contracts/events.ts";
import {
  compactionInstructions,
  extractIdentifiers,
} from "../packages/context/identifiers.ts";
import { shellSnapshot } from "../packages/core/snapshots.ts";
import { externalTurn, systemPrompt } from "../packages/runtimes/prompt.ts";
import type { Tools } from "../packages/contracts/tools.ts";

test("automation turns returning SILENT_OK complete without posting a visible chat bubble", async (ctx) => {
  const { core } = fixture(ctx);
  core.runtime.run = async () => silentReplyToken;
  const { messageId } = core.conversations.send(
    "main",
    input("定时巡检：检查系统状态"),
    "automation",
  );
  await core.turn(core.s.msg(messageId));
  const messages = core.s.messages("main");
  assert.equal(
    messages.filter((m) => m.role === "assistant").length,
    0,
  );
  assert.equal(core.s.msg(messageId).status, "done");
  assert.equal(core.s.msg(messageId).meta.suppressed, true);
  assert.equal(isSilentReply("SILENT_OK"), true);
  assert.equal(isSilentReply("SILENT_OK."), true);
  assert.equal(isSilentReply("发现一项异常"), false);
});

test("temporary memories respect expiresAt in hot context and expireStale archives them", (ctx) => {
  const { core } = fixture(ctx);
  const { memory } = core;
  const past = new Date(Date.now() - 3600_000).toISOString();
  const future = new Date(Date.now() + 86400_000).toISOString();
  const expired = memory.add("main", {
    scope: "private",
    key: "temp-expired",
    content: "今天的临时会议室在 302",
    expiresAt: past,
  });
  const active = memory.add("main", {
    scope: "private",
    key: "temp-active",
    content: "明天上午发布 1.2.0 版本",
    expiresAt: future,
  });

  const hot = memory.hot("main");
  assert.ok(!hot.memory.some((line) => line.includes("302")));
  assert.ok(hot.memory.some((line) => line.includes("1.2.0")));
  assert.equal(
    memory.recall("main", { query: "302", includeArchive: false }).total,
    0,
  );
  assert.throws(() => memory.get("main", expired.id));

  const archived = memory.expireStale("main");
  assert.deepEqual(archived, [expired.id]);
  assert.equal(memory.get("main", active.id).status, "confirmed");
  assert.throws(() => memory.get("main", expired.id));
});

test("compactionInstructions preserves active work and extracts unique code/URL handles", () => {
  const ids = extractIdentifiers(
    [
      "请查看 `packages/core/compaction.ts` 和提交 `4efaf52`",
      "线上地址 https://example.com/run/9012。",
      "再次提到 `packages/core/compaction.ts` 的第 72 行",
    ].join("\n"),
  );
  assert.deepEqual(
    ids.map((item) => item.value),
    ["4efaf52", "https://example.com/run/9012", "packages/core/compaction.ts"],
  );
  assert.match(ids[2].line, /第 72 行/);

  const instructions = compactionInstructions({
    messages: [{ text: "正在修改 `packages/memory/index.ts` 修复修订流程" }],
    commitments: [{ title: "补齐单元测试", next: "运行 npm test" }],
    tasks: [{ title: "构建发布包", status: "waiting_input", question: "是否同步发版？" }],
  });
  assert.ok(instructions);
  assert.match(instructions, /补齐单元测试/);
  assert.match(instructions, /构建发布包/);
  assert.match(instructions, /packages\/memory\/index\.ts/);
});

test("shellSnapshot aggregates pending approvals, waiting tasks, and pending memory proposals/revisions", (ctx) => {
  const { core } = fixture(ctx);
  const confirmed = core.memory.add("main", {
    scope: "private",
    key: "deploy_rule",
    content: "发布前先跑测试",
  });
  core.memory.add(
    "main",
    {
      scope: "private",
      key: "deploy_rule",
      content: "发布前先跑测试和类型检查",
    },
    "run_rev",
  );
  core.memory.add(
    "main",
    { content: "偏好简洁结论" },
    "run_new",
  );
  core.s.put("task", {
    conversationId: "main",
    title: "数据库迁移",
    status: "waiting_input",
    question: "是否允许清空旧表？",
  });

  const snap = shellSnapshot(core);
  assert.equal(snap.waitingTasks.length, 1);
  assert.equal(snap.waitingTasks[0].title, "数据库迁移");
  assert.equal(snap.waitingTasks[0].question, "是否允许清空旧表？");
  assert.equal(snap.pendingMemories.length, 2);
  assert.equal(
    snap.pendingMemories.find((m) => m.id === confirmed.id)?.pendingContent,
    "发布前先跑测试和类型检查",
  );
});

test("systemPrompt isolates natural companion voice from concise and background task roles", () => {
  const stubTools = {
    memory_propose: {
      description: "propose memory",
      parameters: {},
      listed: true,
      call: async () => "",
    },
  } as unknown as Tools;

  const natural = systemPrompt(
    {
      identity: {
        name: "梭",
        owner: "",
        tone: "natural",
        style: "",
        language: "",
        soul: "",
        user: "",
      },
      source: "user",
    },
    stubTools,
    "pi/openai/gpt-5.4",
  );
  assert.match(natural, /Voice and presence/);
  assert.match(natural, /Getting to know the user/);
  assert.doesNotMatch(natural, /"梭"/);

  const knownUser = systemPrompt(
    {
      identity: {
        name: "梭",
        owner: "小明",
        tone: "natural",
        style: "直率",
        language: "中文",
        soul: "有主见、重效率",
        user: "前端工程师\n喜欢简洁表达",
      },
      source: "user",
    },
    stubTools,
    "pi/openai/gpt-5.4",
  );
  assert.doesNotMatch(knownUser, /Getting to know the user/);
  assert.match(knownUser, /Call the user: 小明/);
  assert.match(knownUser, /前端工程师\n喜欢简洁表达/);
  assert.doesNotMatch(knownUser, /\\n/);

  const concise = systemPrompt(
    {
      identity: {
        name: "梭",
        owner: "小明",
        tone: "concise",
        style: "",
        language: "",
        soul: "",
        user: "",
      },
      source: "user",
    },
    stubTools,
    "pi/openai/gpt-5.4",
  );
  assert.doesNotMatch(concise, /Voice and presence/);
  assert.match(concise, /How to work/);

  const worker = systemPrompt(
    {
      identity: {
        name: "梭",
        owner: "小明",
        tone: "natural",
        style: "",
        language: "",
        soul: "",
        user: "",
      },
      source: "worker",
    },
    stubTools,
    "pi/openai/gpt-5.4",
  );
  assert.doesNotMatch(worker, /Voice and presence/);
  assert.match(worker, /How to work/);
});

test("externalTurn formats earlier conversation as readable dialogue instead of raw JSON", () => {
  const rendered = externalTurn(
    {
      now: "2026-12-27 23:45",
      timezone: "Asia/Shanghai",
      history: [
        { role: "user", text: "你好", created: Date.now() },
        { role: "assistant", text: "嗨，有什么事？", created: Date.now() },
      ],
    } as Parameters<typeof externalTurn>[0],
    "帮我看看这个",
  );
  assert.match(rendered, /【Earlier conversation, reference only】/);
  assert.match(rendered, /Assistant: 嗨，有什么事？/);
  assert.doesNotMatch(rendered, /\[\{"speaker":/);
});

test("react tool attaches deduplicated emoji reactions to the triggering user message", async (ctx) => {
  const { core } = fixture(ctx);
  core.runtime.run = async (req) => {
    assert.ok(req.tools.react, "react tool should be exposed on primary turn");
    await req.tools.react.call({ emoji: "👀" });
    await req.tools.react.call({ emoji: "👀" });
    await req.tools.react.call({ emoji: "👍" });
    return "搞定了";
  };
  const { messageId } = core.conversations.send("main", input("帮我看看这个"));
  await core.turn(core.s.msg(messageId));
  const msg = core.s.msg(messageId);
  assert.deepEqual(msg.meta.reactions, ["👀", "👍"]);
});
