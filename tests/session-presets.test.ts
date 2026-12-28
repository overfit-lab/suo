import test from "node:test";
import assert from "node:assert/strict";
import {
  defaultAgentPresets,
  formatPresetsPrompt,
  parseAgentPresets,
  serializeAgentPresets,
  validateAgentPresets,
} from "../packages/contracts/presets.ts";
import { preferenceError } from "../packages/contracts/settings.ts";
import { resolveSessionModel } from "../packages/context/modelSettings.ts";
import { fixture, idle, input } from "./fixture.ts";

test("agent presets default to 3 built-in tiers and support custom add/edit/delete", () => {
  const defaults = defaultAgentPresets();
  assert.equal(defaults.length, 3);
  assert.deepEqual(
    defaults.map((p) => p.id),
    ["fast", "coding", "deep"],
  );

  const custom = [
    ...defaults.slice(0, 2),
    {
      id: "review",
      name: "独立审查",
      summary: "只读审查改动与潜在缺陷",
      backend: "pi/openai/gpt-4o",
      effort: "high" as const,
      permission: "plan" as const,
    },
  ];
  const raw = serializeAgentPresets(custom);
  assert.equal(
    validateAgentPresets(raw, {
      availableModels: () => ["pi/openai/gpt-4o"],
    }),
    null,
  );
  assert.equal(
    preferenceError("agent.presets", raw, {
      availableModels: () => ["pi/openai/gpt-4o"],
    }),
    null,
  );
  const parsed = parseAgentPresets(raw);
  assert.equal(parsed.length, 3);
  assert.equal(parsed[2].id, "review");
  assert.match(formatPresetsPrompt(parsed), /review（独立审查）/);
});

test("resolveSessionModel applies preset backend/model/effort/permission and lets explicit overrides win", () => {
  const presets = serializeAgentPresets([
    {
      id: "coding",
      name: "主力编码",
      summary: "编码任务",
      backend: "codex",
      model: "gpt-5-codex",
      effort: "high",
      permission: "auto",
    },
    {
      id: "review",
      name: "代码审查",
      summary: "只读审查",
      backend: "pi/openai/gpt-4o",
      effort: "medium",
      permission: "plan",
    },
  ]);
  const prefs = {
    "agent.default": "pi/openai/gpt-4o-mini",
    "agent.presets": presets,
  };

  const coding = resolveSessionModel(prefs, {}, { preset: "coding" });
  assert.equal(coding.backend, "codex");
  assert.equal(coding.model, "gpt-5-codex");
  assert.equal(coding.effort, "high");
  assert.equal(coding.presetId, "coding");

  const review = resolveSessionModel(prefs, {}, { preset: "代码审查" });
  assert.equal(review.backend, "pi/openai/gpt-4o");
  assert.equal(review.effort, "medium");
  assert.equal(review.permission, "plan");

  const overridden = resolveSessionModel(
    prefs,
    {},
    { preset: "coding", effort: "low" },
  );
  assert.equal(overridden.backend, "codex");
  assert.equal(overridden.effort, "low");
});

test("spawn_session creates a real child session with preset, supports wait_sessions, and promotes to foreground", async (t) => {
  const { core } = fixture(t);
  const presets = serializeAgentPresets([
    {
      id: "review",
      name: "独立审查",
      summary: "只读审查",
      backend: "",
      effort: "high",
      permission: "plan",
    },
  ]);
  core.s.patch("preferences", {
    values: { ...core.s.prefs(), "agent.presets": presets },
  });

  let spawnedId = "";
  let waitedReply = "";
  const origRun = core.runtime.run.bind(core.runtime);
  core.runtime.run = async (req) => {
    if (req.context.conversationId === "main" && req.tools.spawn_session) {
      const child = (await req.tools.spawn_session.call({
        title: "审查额度逻辑",
        prompt: "请只读审查额度排序逻辑",
        preset: "review",
        isolatedContext: true,
      })) as { id: string; permission: string; preset?: string; background: boolean };
      spawnedId = child.id;
      assert.equal(child.permission, "plan");
      assert.equal(child.preset, "review");
      assert.equal(child.background, true);

      const states = (await req.tools.wait_sessions.call({
        ids: [child.id],
      })) as Record<string, { status: string; reply?: string }>;
      waitedReply = states[child.id]?.reply ?? "";
      return `已汇总：${waitedReply}`;
    }
    if (req.context.conversationId === spawnedId) {
      // Isolated child session omits personal profile/memory.
      assert.equal(req.context.identity?.user, undefined);
      return "审查完成，未发现问题";
    }
    return origRun(req);
  };

  core.conversations.send("main", input("帮我派一个审查子会话"));
  await idle(core);

  assert.ok(spawnedId);
  assert.equal(waitedReply, "审查完成，未发现问题");

  const childBefore = core.s.need(spawnedId, "conversation");
  assert.equal(childBefore.parentId, "main");
  assert.equal(childBefore.background, true);
  assert.equal(childBefore.preset, "review");

  // One-click promote to foreground top-level session.
  const promoted = core.conversations.change(spawnedId, {
    parentId: null,
    background: false,
  });
  assert.equal(promoted.parentId, null);
  assert.equal(promoted.background, false);
});

test("send_session, read_session, list_sessions and cancel_session manage child sessions cleanly", async (t) => {
  const { core } = fixture(t);
  let childId = "";
  let secondReply = "";
  let listedCount = 0;

  core.runtime.run = async (req) => {
    if (req.context.conversationId === "main") {
      const child = (await req.tools.spawn_session.call({
        title: "调研子会话",
        prompt: "第一轮任务",
        preset: "fast",
      })) as { id: string };
      childId = child.id;
      await req.tools.wait_sessions.call({ ids: [childId] });
      await req.tools.send_session.call({ id: childId, text: "补充第二轮要求" });
      const settled = (await req.tools.wait_sessions.call({
        ids: [childId],
      })) as Record<string, { reply?: string }>;
      secondReply = settled[childId]?.reply ?? "";
      const read = (await req.tools.read_session.call({
        id: childId,
        limit: 10,
      })) as { messages: Array<{ text: string }> };
      assert.ok(read.messages.some((m) => m.text.includes("补充第二轮要求")));
      const listed = (await req.tools.list_sessions.call({})) as Array<{
        id: string;
      }>;
      listedCount = listed.length;
      await req.tools.cancel_session.call({ id: childId, archive: true });
      return "全部完成";
    }
    if (req.input.includes("第二轮")) return "第二轮已完成";
    return "第一轮已完成";
  };

  core.conversations.send("main", input("开始调研"));
  await idle(core);

  assert.ok(childId);
  assert.equal(secondReply, "第二轮已完成");
  assert.equal(listedCount, 1);
  assert.equal(core.s.need(childId, "conversation").archived, true);
});
