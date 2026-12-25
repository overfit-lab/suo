import { test } from "node:test";
import assert from "node:assert/strict";
import type { Message } from "../packages/contracts/index.ts";
import type { Feed } from "../packages/contracts/http.ts";
import { invalidationKeys } from "../apps/web/src/api/eventRouting.ts";
import { ALL_QUERY_KEYS } from "../apps/web/src/api/queryKeys.ts";
import {
  applyDelta,
  mergeMessage,
  pendingMessages,
  type PendingMessage,
} from "../apps/web/src/chat/messaging.ts";

function message(
  id: string,
  seq: number,
  meta: Record<string, any> = {},
): Message {
  return {
    id,
    conversationId: "main",
    seq,
    role: "user",
    text: id,
    created: seq,
    source: "web",
    status: "queued",
    meta,
  };
}

function pending(clientMessageId: string): PendingMessage {
  return {
    clientMessageId,
    text: clientMessageId,
    attachments: [],
    mode: "queue",
    createdAt: 1,
    state: "sending",
    request: {
      mode: "queue",
      text: clientMessageId,
      attachmentIds: [],
      clientMessageId,
    },
  };
}

test("pending messages stay visible until the feed confirms them by clientMessageId", () => {
  const items = [pending("a"), pending("b")];
  assert.deepEqual(
    pendingMessages(items, [message("m1", 1, { clientMessageId: "a" })]).map(
      (item) => item.clientMessageId,
    ),
    ["b"],
  );
  assert.equal(pendingMessages(items, []).length, 2);
});

test("a receipt message is merged once, keeps order, and starts live state when running", () => {
  const feed: Feed = {
    messages: [message("m2", 2)],
    live: null,
    historyRevision: 0,
  };
  const merged = mergeMessage(feed, message("m1", 1));
  assert.deepEqual(
    merged.messages.map((row) => row.id),
    ["m1", "m2"],
  );
  assert.equal(mergeMessage(merged, message("m1", 1)), merged);

  const runningMsg: Message = { ...message("m3", 3), status: "running" };
  const started = mergeMessage(merged, runningMsg, "run_1");
  assert.deepEqual(started.live, { id: "run_1", text: "" });
  assert.equal(started.messages.at(-1)?.status, "running");
});

test("stream deltas accumulate for the active reply and preserve its activity", () => {
  const feed: Feed = {
    messages: [],
    live: { id: "r1", text: "你", activity: { steps: [] } as any },
    historyRevision: 0,
  };
  const next = applyDelta(feed, { id: "r1", delta: "好", offset: 1 })!;
  assert.equal(next.live?.text, "你好");
  assert.deepEqual(next.live?.activity, { steps: [] });
  assert.equal(applyDelta(next, { id: "r1", delta: "好", offset: 1 }), next);
  assert.equal(applyDelta(next, { id: "r1", delta: "？", offset: 4 }), undefined);
  const switched = applyDelta(next, { id: "r2", delta: "新", offset: 0 })!;
  assert.deepEqual(switched.live, { id: "r2", text: "新" });
});

test("invalidationKeys routes SSE events to domain queries without unnecessary shell refetches", () => {
  assert.deepEqual(
    invalidationKeys([
      { type: "message.running", conversationId: "c1" },
      { type: "operation.created", conversationId: "c1" },
    ]),
    [["messages", "c1"], ["taskActivity"]],
  );
  assert.deepEqual(
    invalidationKeys([{ type: "run.settled", conversationId: "c1" }]),
    [["shell"], ["messages", "c1"], ["taskActivity"]],
  );
  assert.deepEqual(invalidationKeys([{ type: "skill.created" }]), [
    ["automation"],
    ["learning"],
    ["skill"],
    ["skillEvidence"],
  ]);
  assert.deepEqual(invalidationKeys([
    { type: "learningState.updated" },
    { type: "learningReport.updated" },
  ]), [["learning"]]);
  assert.deepEqual(invalidationKeys([{ type: "schedule.updated" }]), [
    ["calendar"],
  ]);
  assert.deepEqual(invalidationKeys([{ type: "refresh" }]), ALL_QUERY_KEYS);
});
