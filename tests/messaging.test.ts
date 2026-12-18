import { test } from "node:test";
import assert from "node:assert/strict";
import type { Message } from "../packages/contracts/index.ts";
import {
  applyDelta,
  mergeMessage,
  pendingMessages,
  type Feed,
  type PendingMessage,
} from "../apps/web/src/messaging.ts";

function message(
  id: string,
  seq: number,
  meta: Record<string, any> = {},
): Message {
  return {
    id,
    chat: "main",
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

test("a receipt message is merged once and keeps sequence order", () => {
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
});

test("stream deltas accumulate for the active reply and preserve its activity", () => {
  const feed: Feed = {
    messages: [],
    live: { id: "r1", text: "你", activity: { steps: [] } as any },
    historyRevision: 0,
  };
  const next = applyDelta(feed, { id: "r1", delta: "好" })!;
  assert.equal(next.live?.text, "你好");
  assert.deepEqual(next.live?.activity, { steps: [] });
  const switched = applyDelta(next, { id: "r2", delta: "新" })!;
  assert.deepEqual(switched.live, { id: "r2", text: "新" });
});
