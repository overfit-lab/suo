import assert from "node:assert/strict";
import { test } from "node:test";
import { chatTimeline } from "../apps/web/src/chat/chatTimeline.ts";
import { applyDelta } from "../apps/web/src/chat/messaging.ts";
import type { DeltaEvent } from "../packages/contracts/events.ts";
import type { Feed } from "../packages/contracts/http.ts";
import { conversationFeed } from "../packages/conversations/view.ts";
import { backend, reply } from "./chatStream.ts";
import { fixture, idle, input } from "./fixture.ts";

function displayed(feed: Feed) {
  return chatTimeline(feed.messages, feed.live).map((row) => row.text);
}

test("stopping after a steer keeps the partial replies and notice in order", async (context) => {
  const { core } = fixture(context);
  core.runtime.setKey("opencode-go", "fixture");
  core.s.patch("main", { backend });
  let calls = 0;
  context.mock.method(globalThis, "fetch", async () => {
    if (calls++ === 0) {
      core.submit("main", { ...input("换个角度"), mode: "steer" }, "web");
      return reply("第一点。");
    }
    core.s.events.once("delta", () => core.stopTurn("main"));
    return reply("换个角度看……");
  });
  core.submit("main", input("分析一下"), "web");
  await idle(core);
  assert.deepEqual(displayed(conversationFeed(core, "main")), [
    "分析一下",
    "第一点。",
    "换个角度",
    "换个角度看……",
    "这次回复已停止。",
  ]);
});

test("Pi displays text before and after a tool call as separate replies", async (context) => {
  const { core } = fixture(context);
  core.runtime.setKey("opencode-go", "fixture");
  core.s.patch("main", { backend });
  let calls = 0;
  context.mock.method(globalThis, "fetch", async () =>
    calls++ === 0
      ? reply([{ name: "time_get" }], 100, "我先看看。")
      : reply("现在是下午。"),
  );
  core.submit("main", input("几点了？"), "web");
  await idle(core);
  const feed = conversationFeed(core, "main");
  assert.deepEqual(displayed(feed), ["几点了？", "我先看看。", "现在是下午。"]);
  assert.equal(feed.messages.at(-1)?.text, "我先看看。\n\n现在是下午。");
});

test("Pi interleaves replies and steers during streaming, refresh and restart", async (context) => {
  const { core, restart } = fixture(context);
  core.runtime.setKey("opencode-go", "fixture");
  core.s.patch("main", { backend });
  const notes = ["改成表格", "加上单位"];
  const replies = ["原文。\n\n第二段。", "表格。", "单位是米。"];
  const expected = [
    "查资料",
    replies[0],
    notes[0],
    replies[1],
    notes[1],
    replies[2],
  ];
  let calls = 0;
  context.mock.method(globalThis, "fetch", async () => {
    const note = notes[calls];
    if (note) core.submit("main", { ...input(note), mode: "steer" }, "web");
    return reply(replies[calls++]);
  });
  let feed: Feed = { messages: [], live: null, historyRevision: 0 };
  const streamed: string[][] = [];
  const refreshed: string[][] = [];
  core.s.events.on("delta", (event: DeltaEvent) => {
    feed = applyDelta({ ...feed, messages: core.s.messages("main") }, event)!;
    streamed.push(displayed(feed));
    refreshed.push(displayed(conversationFeed(core, "main")));
  });
  core.submit("main", input("查资料"), "web");
  await idle(core);
  assert.equal(calls, 3);
  assert.equal(core.s.all("run").length, 1);
  assert.deepEqual(streamed, [
    expected.slice(0, 3),
    expected.slice(0, 5),
    expected,
  ]);
  assert.deepEqual(refreshed, streamed);
  assert.deepEqual(displayed(conversationFeed(core, "main")), expected);
  assert.deepEqual(
    displayed(conversationFeed(await restart(), "main")),
    expected,
  );
});
