import test from "node:test";
import assert from "node:assert/strict";
import { preferenceError } from "../packages/contracts/settings.ts";
import { resolveUtilityModel } from "../packages/context/modelSettings.ts";
import {
  cleanGeneratedTitle,
  generateConversationTitle,
} from "../packages/core/titleGeneration.ts";
import { mainConversationId } from "../packages/contracts/index.ts";
import { fixture, idle, input } from "./fixture.ts";

test("agent.utility validates against available API models only", () => {
  const ctx = {
    installedBackends: () => ["claude", "codex"],
    availableModels: () => ["pi/openai/gpt-4o-mini", "pi/google/gemini-2.5-flash"],
  };
  assert.equal(preferenceError("agent.utility", "", ctx), null);
  assert.equal(
    preferenceError("agent.utility", "pi/openai/gpt-4o-mini", ctx),
    null,
  );
  assert.ok(preferenceError("agent.utility", "claude", ctx));
  assert.ok(preferenceError("agent.utility", "pi/unknown/model", ctx));
});

test("resolveUtilityModel prefers configured agent.utility and falls back to pi backend", () => {
  assert.equal(
    resolveUtilityModel(
      { "agent.utility": "pi/google/gemini-2.5-flash" },
      "claude",
    ),
    "pi/google/gemini-2.5-flash",
  );
  assert.equal(
    resolveUtilityModel({}, "pi/openai/gpt-4o"),
    "pi/openai/gpt-4o",
  );
  assert.equal(resolveUtilityModel({}, "claude"), null);
});

test("cleanGeneratedTitle normalizes quotes, prefixes, punctuation and length", () => {
  assert.equal(
    cleanGeneratedTitle('标题：「优化侧边栏额度显示」。\n补充说明'),
    "优化侧边栏额度显示",
  );
  assert.equal(
    cleanGeneratedTitle('Title: "Fix sidebar quota order!"'),
    "Fix sidebar quota order",
  );
  assert.equal(cleanGeneratedTitle("   \n  "), "");
});

test("generateConversationTitle updates auto-titled conversation using configured utility model", async (t) => {
  const { core } = fixture(t);
  const utilityBackend = "pi/openai/gpt-4o-mini";
  core.s.patch("preferences", {
    values: { ...core.s.prefs(), "agent.utility": utilityBackend },
  });

  const calls: Array<{ backend: string; input: string }> = [];
  core.runtime.completeUtility = async (req) => {
    calls.push({ backend: req.backend, input: req.input });
    return "侧边栏额度展示优化";
  };

  const conv = core.conversations.new({});
  const sent = core.conversations.send(
    conv.id,
    input("帮我调整一下左侧边栏的额度显示优先级，5小时额度优先展示"),
  );
  await idle(core);

  // Allow fire-and-forget title generation to settle.
  await new Promise((resolve) => setTimeout(resolve, 20));

  assert.equal(calls.length, 1);
  assert.equal(calls[0].backend, utilityBackend);
  const updated = core.s.need(conv.id, "conversation");
  assert.equal(updated.title, "侧边栏额度展示优化");
  assert.equal(updated.titleSource, sent.messageId);

  // Subsequent messages do not trigger title regeneration.
  core.conversations.send(conv.id, input("再帮我看看周额度的排序"));
  await idle(core);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(calls.length, 1);
  assert.equal(core.s.need(conv.id, "conversation").title, "侧边栏额度展示优化");
});

test("generateConversationTitle preserves manual rename made while generating", async (t) => {
  const { core } = fixture(t);
  core.s.patch("preferences", {
    values: { ...core.s.prefs(), "agent.utility": "pi/openai/gpt-4o-mini" },
  });

  let release!: (title: string) => void;
  core.runtime.completeUtility = () =>
    new Promise<string>((resolve) => {
      release = resolve;
    });

  const conv = core.conversations.new({});
  const sent = core.conversations.send(
    conv.id,
    input("这是一段较长的首轮提问内容"),
  );
  const pending = generateConversationTitle(core, {
    conversationId: conv.id,
    messageId: sent.messageId,
    userText: "这是一段较长的首轮提问内容",
    assistantText: "好的，我来帮你处理。",
    fallbackBackend: "claude",
  });

  // User renames the conversation manually before the utility model responds.
  core.conversations.change(conv.id, { title: "我手动改的标题" });
  release("自动生成的标题");
  const changed = await pending;

  assert.equal(changed, false);
  assert.equal(core.s.need(conv.id, "conversation").title, "我手动改的标题");
});

test("generateConversationTitle skips main conversation", async (t) => {
  const { core } = fixture(t);
  let called = false;
  core.runtime.completeUtility = async () => {
    called = true;
    return "不应覆盖主对话";
  };

  const changed = await generateConversationTitle(core, {
    conversationId: mainConversationId,
    messageId: "msg_1",
    userText: "你好",
    assistantText: "你好！",
    fallbackBackend: "pi/openai/gpt-4o-mini",
  });

  assert.equal(changed, false);
  assert.equal(called, false);
  assert.equal(core.s.need(mainConversationId, "conversation").title, "主对话");
});
