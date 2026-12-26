import { test } from "node:test";
import assert from "node:assert/strict";
import { fixture, idle } from "./fixture.ts";
import { QqChannel } from "../packages/qq/channel.ts";
import { QqRateLimiter } from "../packages/qq/limiter.ts";
import { FakeTransport, configureCore, until } from "./qqFixture.ts";
import { chunkText, QQ_TEXT_LIMIT } from "../packages/qq/chunk.ts";
import {
  QqRestClient,
  QQ_SANDBOX_API_BASE,
  QQ_TOKEN_URL,
} from "../packages/qq/rest.ts";
import {
  createSdkTransport,
  normalizeSdkMessage,
} from "../packages/qq/sdk.ts";
import type {
  QqIncoming,
  QqOutgoing,
  QqStoredConfig,
} from "../packages/qq/types.ts";

const config: QqStoredConfig = {
  enabled: true,
  appId: "app-1",
  appSecret: "sec-1",
  sandbox: true,
  allowedUsers: ["openid-1"],
  allowedUsersSource: "local",
  secretSource: "local",
};

test("QQ rate limiter applies the 60-minute C2C passive window per msg_id", () => {
  const now = 1_800_000_000_000;
  const limiter = new QqRateLimiter({ now: () => now });
  const within = limiter.plan(
    "openid-1",
    { msgId: "m1", receivedAt: now },
    now + 59 * 60 * 1000,
  );
  assert.equal(within.allowed, true);
  assert.equal(within.passive, true);
  const beyond = limiter.plan(
    "openid-1",
    { msgId: "m1", receivedAt: now },
    now + 61 * 60 * 1000,
  );
  assert.equal(beyond.allowed, false);
  assert.equal(beyond.passive, false);
  assert.match(beyond.reason || "", /窗口/);
  const active = limiter.plan(
    "openid-1",
    { msgId: "m1", receivedAt: now, allowActive: true },
    now + 61 * 60 * 1000,
  );
  assert.equal(active.allowed, true);
  assert.equal(active.passive, false);
  const noMessage = limiter.plan("openid-1", {}, now);
  assert.equal(noMessage.allowed, false);
  assert.match(noMessage.reason || "", /主动消息/);
});

test("QQ rate limiter counts four replies per inbound msg_id instead of per account", () => {
  const now = 1_800_000_000_000;
  const limiter = new QqRateLimiter({ now: () => now });
  const send = (
    openid: string,
    input: { msgId?: string; receivedAt?: number; allowActive?: boolean },
  ) => {
    const plan = limiter.plan(openid, input, now);
    if (plan.allowed) limiter.commit(plan, openid, now);
    return plan;
  };
  for (let index = 0; index < 4; index++) {
    const plan = send("openid-1", { msgId: "m1", receivedAt: now });
    assert.equal(plan.allowed, true);
    assert.equal(plan.passive, true);
  }
  const blocked = send("openid-1", { msgId: "m1", receivedAt: now });
  assert.equal(blocked.allowed, false);
  assert.match(blocked.reason || "", /上限/);

  const otherMessage = send("openid-1", { msgId: "m2", receivedAt: now });
  assert.equal(otherMessage.allowed, true);
  assert.equal(otherMessage.passive, true);

  const otherAccount = send("openid-2", { msgId: "m1", receivedAt: now });
  assert.equal(otherAccount.allowed, true);
  assert.equal(otherAccount.passive, true);

  const fallback = send("openid-1", {
    msgId: "m1",
    receivedAt: now,
    allowActive: true,
  });
  assert.equal(fallback.allowed, true);
  assert.equal(fallback.passive, false);

  for (let index = 0; index < 6; index++) {
    const active = send("openid-1", { allowActive: true });
    assert.equal(active.allowed, true);
    assert.equal(active.passive, false);
  }
});

test("QQ rate limiter enforces the shared send QPS", () => {
  const now = 1_800_000_000_000;
  const limiter = new QqRateLimiter({
    now: () => now,
    limits: { sendPerSecond: 2 },
  });
  const fresh = { msgId: "qm", receivedAt: now };
  const q1 = limiter.plan("q", fresh, now);
  assert.equal(q1.allowed, true);
  limiter.commit(q1, "q", now);
  const q2 = limiter.plan("q", fresh, now);
  assert.equal(q2.allowed, true);
  limiter.commit(q2, "q", now);
  const q3 = limiter.plan("q", fresh, now);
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
      assert.equal(body.msg_seq, undefined);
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
  const activeReceipt = await client.send({
    openid: "user-b",
    text: "active",
    msgSeq: 1,
    passive: false,
  });
  assert.equal(activeReceipt, "quote-id");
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


test("QQ rate limiter persists passive counts and enforces active per-recipient and daily limits", (ctx) => {
  const { core } = fixture(ctx);
  const start = 1_800_000_000_000;
  let clock = start;
  const limits = { activePerMinutePerUser: 2, activePerDayPerUser: 3 };
  const send = (
    limiter: QqRateLimiter,
    openid: string,
    input: { msgId?: string; receivedAt?: number; allowActive?: boolean },
  ) => {
    const plan = limiter.plan(openid, input, clock);
    if (plan.allowed) limiter.commit(plan, openid, clock);
    return plan;
  };
  const first = new QqRateLimiter({ store: core.s, now: () => clock, limits });
  assert.equal(send(first, "u", { msgId: "m1", receivedAt: start }).passive, true);
  assert.equal(send(first, "u", { msgId: "m1", receivedAt: start }).passive, true);

  const second = new QqRateLimiter({ store: core.s, now: () => clock, limits });
  assert.equal(send(second, "u", { msgId: "m1", receivedAt: start }).passive, true);
  assert.equal(send(second, "u", { msgId: "m1", receivedAt: start }).passive, true);
  const exhausted = second.plan("u", { msgId: "m1", receivedAt: start }, clock);
  assert.equal(exhausted.allowed, false);
  assert.match(exhausted.reason || "", /上限/);

  assert.equal(send(second, "u", { allowActive: true }).passive, false);
  assert.equal(send(second, "u", { allowActive: true }).passive, false);
  const perMinute = second.plan("u", { allowActive: true }, clock);
  assert.equal(perMinute.allowed, false);
  assert.match(perMinute.reason || "", /每分钟/);
  clock += 60_000;
  assert.equal(send(second, "u", { allowActive: true }).passive, false);
  const perDay = second.plan("u", { allowActive: true }, clock);
  assert.equal(perDay.allowed, false);
  assert.match(perDay.reason || "", /每日/);
  clock += 86_400_000;
  assert.equal(send(second, "u", { allowActive: true }).allowed, true);
});

test("QQ channel stops retrying deliveries whose passive reply window has expired", async (ctx) => {
  const { core, restart } = fixture(ctx);
  core.runtime.run = async () => "迟到的回复";
  configureCore(core, ["A"]);
  const errors: string[] = [];
  const logger = { info() {}, error: (line: string) => errors.push(line) };
  let clock = 1_800_000_000_000;
  const transport = new FakeTransport();
  const qq = new QqChannel(core, {
    transportFactory: () => transport,
    now: () => clock,
    sleep: async () => {},
    logger,
  });
  await qq.start();
  transport.emit({
    openid: "A",
    msgId: "expired-1",
    text: "你好",
    receivedAt: clock - 61 * 60 * 1000,
  });
  await idle(core);
  await until(() =>
    core.s.all("qqDelivery").some((row) => row.status === "skipped"),
  );
  assert.equal(transport.sent.length, 0);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /被动回复窗口已过期/);
  // Reconnecting or restarting must not retry or log the expired delivery again.
  transport.handlers?.status?.("disconnected");
  transport.handlers?.status?.("connected");
  await qq.stop();

  const next = await restart();
  const nextTransport = new FakeTransport();
  const resumed = new QqChannel(next, {
    transportFactory: () => nextTransport,
    now: () => clock,
    sleep: async () => {},
    logger,
  });
  await resumed.start();
  await idle(next);
  assert.equal(errors.length, 1);
  assert.equal(nextTransport.sent.length, 0);
  await resumed.stop();
});
