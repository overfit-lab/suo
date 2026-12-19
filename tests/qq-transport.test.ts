import { test } from "node:test";
import assert from "node:assert/strict";
import { QqRateLimiter } from "../apps/server/qq-limiter.ts";
import { chunkText, QQ_TEXT_LIMIT } from "../apps/server/qq-chunk.ts";
import {
  QqRestClient,
  QQ_SANDBOX_API_BASE,
  QQ_TOKEN_URL,
} from "../apps/server/qq-rest.ts";
import {
  createSdkTransport,
  normalizeSdkMessage,
} from "../apps/server/qq-sdk.ts";
import type {
  QqIncoming,
  QqOutgoing,
  QqStoredConfig,
} from "../apps/server/qq-types.ts";

const config: QqStoredConfig = {
  enabled: true,
  appId: "app-1",
  appSecret: "sec-1",
  sandbox: true,
  allowedUsers: ["openid-1"],
  allowedUsersSource: "local",
  secretSource: "local",
};

test("QQ rate limiter enforces passive C2C windows, TTL and send QPS", () => {
  let now = 1_800_000_000_000;
  const limiter = new QqRateLimiter({
    now: () => now,
    limits: {
      c2cPassive: 2,
      passiveWindowMs: 60 * 60 * 1000,
      passiveTtlMs: 5 * 60 * 1000,
      sendPerSecond: 2,
    },
  });
  const send = (
    openid: string,
    input: { msgId?: string; receivedAt?: number },
  ) => {
    const plan = limiter.plan(openid, input, now);
    if (plan.allowed) limiter.commit(plan, openid, now);
    return plan;
  };
  const fresh = { msgId: "m1", receivedAt: now };
  assert.equal(send("openid-1", fresh).passive, true);
  assert.equal(send("openid-1", fresh).passive, true);
  const blocked = send("openid-1", fresh);
  assert.equal(blocked.allowed, false);
  assert.match(blocked.reason || "", /上限/);

  const expired = send("openid-2", {
    msgId: "old",
    receivedAt: now - 6 * 60 * 1000,
  });
  assert.equal(expired.allowed, false);
  assert.match(expired.reason || "", /窗口/);

  const active = send("openid-3", {});
  assert.equal(active.allowed, false);
  assert.match(active.reason || "", /主动消息/);

  const qpsNow = now;
  const qps = new QqRateLimiter({
    now: () => qpsNow,
    limits: { sendPerSecond: 2 },
  });
  const freshAtQps = { msgId: "qm", receivedAt: qpsNow };
  const q1 = qps.plan("q", freshAtQps, qpsNow);
  assert.equal(q1.allowed, true);
  qps.commit(q1, "q", qpsNow);
  const q2 = qps.plan("q", freshAtQps, qpsNow);
  assert.equal(q2.allowed, true);
  qps.commit(q2, "q", qpsNow);
  const q3 = qps.plan("q", freshAtQps, qpsNow);
  assert.equal(q3.allowed, true);
  assert.equal(q3.waitMs, 1000);
});

test("QQ text chunking keeps code points and respects the limit", () => {
  assert.deepEqual(chunkText(""), []);
  assert.deepEqual(chunkText("你好"), ["你好"]);
  const long = "第一段。".repeat(500) + "结尾😀";
  const chunks = chunkText(long, 200);
  assert.ok(chunks.length > 1);
  assert.ok(chunks.every((item) => Array.from(item).length <= 200));
  assert.equal(chunks.join(""), long);
  assert.deepEqual(chunkText("😀".repeat(10), 4), [
    "😀😀😀😀",
    "😀😀😀😀",
    "😀😀",
  ]);
  assert.ok(QQ_TEXT_LIMIT > 0);
});

test("QQ REST client caches tokens, sends passive C2C replies and retries failures", async () => {
  const calls: { url: string; init: any }[] = [];
  let failNextSend = true;
  const fetchImpl = async (
    input: string | URL | Request,
    init?: RequestInit,
  ) => {
    const url = String(input);
    calls.push({ url, init });
    if (url === QQ_TOKEN_URL)
      return new Response(
        JSON.stringify({ access_token: "token-1", expires_in: 7200 }),
        { status: 200 },
      );
    const body = JSON.parse(String(init?.body || "{}"));
    if (failNextSend) {
      failNextSend = false;
      return new Response("busy", { status: 500 });
    }
    if (url.includes("/users/user-a/")) {
      assert.equal(body.content, "hello");
      assert.equal(body.msg_id, "m1");
      assert.equal(body.msg_seq, 2);
    } else {
      assert.equal(body.msg_id, undefined);
    }
    return new Response(
      JSON.stringify({ id: "ok", ext_info: { ref_idx: "quote-id" } }),
      { status: 200 },
    );
  };
  const client = new QqRestClient({
    appId: "app",
    appSecret: "secret",
    sandbox: true,
    fetchImpl: fetchImpl as unknown as typeof fetch,
    sleep: async () => {},
    now: () => 1000,
  });
  const receipt = await client.send({
    openid: "user-a",
    text: "hello",
    msgId: "m1",
    msgSeq: 2,
    passive: true,
  });
  assert.equal(receipt, "quote-id");
  assert.equal(calls.length, 3);
  assert.equal(calls[0].url, QQ_TOKEN_URL);
  assert.deepEqual(JSON.parse(String(calls[0].init.body)), {
    appId: "app",
    clientSecret: "secret",
  });
  assert.equal(calls[1].url, QQ_SANDBOX_API_BASE + "/v2/users/user-a/messages");
  assert.equal(calls[1].init.headers.authorization, "QQBot token-1");
  await client.send({
    openid: "user-b",
    text: "active",
    msgSeq: 1,
    passive: false,
  });
  assert.equal(calls.length, 4);
  assert.equal(calls[3].url, QQ_SANDBOX_API_BASE + "/v2/users/user-b/messages");
  assert.equal(calls.filter((call) => call.url === QQ_TOKEN_URL).length, 1);
});

test("QQ SDK transport accepts only C2C openid messages and uses the REST sender", async () => {
  const sent: QqOutgoing[] = [];
  const received: QqIncoming[] = [];
  let options: any;
  let stopped = false;
  const listeners = new Map<string, (...args: any[]) => void>();
  class FakeBot {
    constructor(opts: any) {
      options = opts;
    }
    on(name: string, listener: (...args: any[]) => void) {
      listeners.set(name, listener);
      return this;
    }
    start() {
      listeners.get("connection")?.("connected");
      return new Promise<void>(() => {});
    }
    async stop() {
      stopped = true;
    }
  }
  const transport = createSdkTransport(config, {
    load: async () => ({ QQBot: FakeBot }),
    rest: {
      async send(message: QqOutgoing) {
        sent.push(message);
      },
    },
  });
  await transport.start({
    message: (message) => received.push(message),
    status: () => {},
  });
  assert.equal(options.baseUrl, QQ_SANDBOX_API_BASE);
  assert.equal(options.appId, "app-1");
  assert.equal(options.appSecret, "sec-1");
  assert.equal(options.transport, "websocket");
  assert.equal(typeof options.intents, "number");

  listeners.get("message")?.(
    {},
    {
      kind: "c2c",
      author: { id: "user-openid-1" },
      content: "你好",
      messageId: "m1",
      timestamp: "2026-01-01T00:00:00Z",
      replyTarget: { scope: "c2c", targetId: "user-openid-1", msgId: "m1" },
    },
  );
  listeners.get("message")?.(
    {},
    {
      kind: "group",
      author: { id: "member-openid-1" },
      content: "<@!bot> 群你好",
      messageId: "g1",
      groupOpenid: "group-openid-1",
      mentions: [{ bot: true }],
      replyTarget: {
        scope: "group",
        targetId: "group-openid-1",
        msgId: "g1",
      },
    },
  );
  listeners.get("message")?.(
    {},
    {
      kind: "guild",
      author: { id: "guild-user" },
      content: "频道消息",
      messageId: "ch1",
      replyTarget: { scope: "group", targetId: "ch", msgId: "ch1" },
    },
  );

  assert.equal(received.length, 1);
  assert.equal(received[0].openid, "user-openid-1");
  assert.equal(received[0].msgId, "m1");
  assert.equal(received[0].text, "你好");

  const outgoing: QqOutgoing = {
    openid: "user-openid-1",
    text: "hi",
    msgId: "m1",
    msgSeq: 1,
    passive: true,
  };
  await transport.send(outgoing);
  assert.deepEqual(sent, [outgoing]);
  await transport.stop();
  assert.equal(stopped, true);
});

test("QQ SDK message normalization ignores groups and reads author.user_openid", () => {
  const c2c = normalizeSdkMessage(
    {
      kind: "c2c",
      author: { id: "openid-abc" },
      content: "  你好  ",
      refMsgIdx: "quote-id",
      messageId: "m1",
      timestamp: "2026-01-01T00:00:00Z",
      replyTarget: { scope: "c2c", targetId: "openid-abc", msgId: "m1" },
    },
    123,
  );
  assert.deepEqual(c2c, {
    openid: "openid-abc",
    refMsgIdx: "quote-id",
    msgId: "m1",
    text: "你好",
    receivedAt: Date.parse("2026-01-01T00:00:00Z"),
  });
  const rawOpenid = normalizeSdkMessage(
    {
      kind: "c2c",
      content: "在",
      messageId: "m2",
      raw: { author: { user_openid: "openid-raw" } },
    },
    456,
  );
  assert.equal(rawOpenid?.openid, "openid-raw");
  assert.equal(rawOpenid?.receivedAt, 456);
  assert.equal(
    normalizeSdkMessage({
      kind: "group",
      author: { id: "member-openid" },
      content: "<@!bot> hi",
      messageId: "g1",
      mentions: [{ bot: true }],
      replyTarget: { scope: "group", targetId: "group-openid", msgId: "g1" },
    }),
    null,
  );
  assert.equal(
    normalizeSdkMessage({
      kind: "c2c",
      author: { id: "openid-abc" },
      content: "你好",
      messageId: "m3",
      replyTarget: { scope: "group", targetId: "group", msgId: "m3" },
    }),
    null,
  );
  assert.equal(
    normalizeSdkMessage({
      kind: "c2c",
      author: { id: "openid-abc" },
      content: "   ",
      messageId: "m4",
    }),
    null,
  );
});

test("QQ rejects C2C messages whose reply target belongs to another account or request", () => {
  for (const target of [
    { targetId: "B", msgId: "m1" },
    { targetId: "A", msgId: "m2" },
  ]) {
    assert.equal(
      normalizeSdkMessage({
        kind: "c2c",
        author: { id: "A" },
        content: "继续",
        messageId: "m1",
        replyTarget: { scope: "c2c", ...target },
      }),
      null,
    );
  }
});
