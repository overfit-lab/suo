import { test } from "node:test";
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { fixture, idle, input } from "./fixture.ts";
import { QqChannel } from "../apps/server/qq-channel.ts";
import {
  readQqConfig,
  saveQqConfig,
  QQ_ALLOWED_USERS_ENV,
  QQ_APP_ID_ENV,
  QQ_APP_SECRET_ENV,
} from "../apps/server/qq-config.ts";
import { createSdkTransport } from "../apps/server/qq-sdk.ts";
import type { QqOutgoing } from "../apps/server/qq-types.ts";
import {
  FakeTransport,
  configureCore,
  enableQq,
  silent,
  until,
  withEnv,
} from "./qqFixture.ts";

test("QQ config is fail-closed and validates whitelist entries", (ctx) => {
  const { core } = fixture(ctx);
  withEnv(ctx, QQ_ALLOWED_USERS_ENV, undefined);
  withEnv(ctx, QQ_APP_ID_ENV, undefined);
  withEnv(ctx, QQ_APP_SECRET_ENV, undefined);
  const cfg = () => readQqConfig(core.s, core.runtime.credentials);
  assert.deepEqual(cfg().allowedUsers, []);
  assert.equal(cfg().allowedUsersSource, "none");
  assert.throws(
    () =>
      saveQqConfig(core.s, core.runtime.credentials, {
        enabled: true,
        appId: "10001",
      }),
    /AppSecret/,
  );
  for (const [list, pattern] of [
    [["   "], /不能为空/],
    [["openid-1", "openid-1"], /重复/],
    [["bad openid"], /格式无效/],
    [["openid!"], /格式无效/],
  ] as const) {
    assert.throws(
      () =>
        saveQqConfig(core.s, core.runtime.credentials, {
          allowedUsers: [...list],
        }),
      pattern,
    );
  }
  const saved = saveQqConfig(core.s, core.runtime.credentials, {
    enabled: false,
    appId: "10001",
    appSecret: "local-secret",
    sandbox: true,
    allowedUsers: ["  openid-A ", "openid_B-2"],
  });
  assert.deepEqual(saved.allowedUsers, ["openid-A", "openid_B-2"]);
  assert.equal(saved.allowedUsersSource, "local");
  assert.equal(saved.secretSource, "local");
  assert.equal(saved.sandbox, true);
  assert.equal(saved.appId, "10001");
  const cleared = saveQqConfig(core.s, core.runtime.credentials, {
    allowedUsers: [],
  });
  assert.deepEqual(cleared.allowedUsers, []);
  assert.equal(cleared.allowedUsersSource, "none");
});

test("QQ uses environment defaults until the account list is saved, including an explicit empty list", (ctx) => {
  const { core } = fixture(ctx);
  withEnv(
    ctx,
    QQ_ALLOWED_USERS_ENV,
    "env-openid-1, env-openid-2, bad openid, env-openid-1, ",
  );
  const credentials = core.runtime.credentials;
  const first = readQqConfig(core.s, credentials);
  assert.deepEqual(first.allowedUsers, ["env-openid-1", "env-openid-2"]);
  assert.equal(first.allowedUsersSource, "environment");
  saveQqConfig(core.s, credentials, { sandbox: true });
  assert.equal(
    readQqConfig(core.s, credentials).allowedUsersSource,
    "environment",
  );
  saveQqConfig(core.s, credentials, { allowedUsers: ["local-openid"] });
  const local = readQqConfig(core.s, credentials);
  assert.deepEqual(local.allowedUsers, ["local-openid"]);
  assert.equal(local.allowedUsersSource, "local");
  saveQqConfig(core.s, credentials, { allowedUsers: [] });
  const empty = readQqConfig(core.s, credentials);
  assert.deepEqual(empty.allowedUsers, []);
  assert.equal(empty.allowedUsersSource, "none");
});

test("QQ channel rejects everything when the whitelist is empty", async (ctx) => {
  const { core } = fixture(ctx);
  withEnv(ctx, QQ_ALLOWED_USERS_ENV, undefined);
  const logs: string[] = [];
  const logger = {
    info: (line: string) => logs.push(line),
    error: (line: string) => logs.push(line),
  };
  core.runtime.run = async (request) => "回复：" + request.input;
  const transport = new FakeTransport();
  const qq = enableQq(core, transport, {
    allowedUsers: [],
    logger,
    now: () => 5000,
  });
  await qq.start();
  transport.emit({
    openid: "UnAuthOpenid_1",
    msgId: "m1",
    text: "私密正文",
    receivedAt: 4000,
  });
  await sleep(30);
  await idle(core);
  assert.equal(transport.sent.length, 0);
  assert.equal(core.s.all("conversation").length, 1);
  assert.equal(core.s.messages("main").length, 0);
  const status = qq.status();
  assert.deepEqual(status.allowedUsers, []);
  assert.deepEqual(status.unauthorizedOpenids, [
    { openid: "UnAuthOpenid_1", receivedAt: 5000 },
  ]);
  assert.ok(logs.some((line) => line.includes("UnAuthOpenid_1")));
  assert.ok(logs.every((line) => !line.includes("私密正文")));
  await qq.stop();
});

test("QQ accounts, Web and CLI share main history and reply only to the originating message", async (ctx) => {
  const { core } = fixture(ctx);
  const histories = new Map<string, string[]>();
  core.runtime.run = async ({ context, input }) => {
    histories.set(
      input,
      (context.history ?? []).map((row) => row.text),
    );
    return "回复：" + input;
  };
  const transport = new FakeTransport();
  const qq = enableQq(core, transport, { allowedUsers: ["A", "B"] });
  await qq.start();
  core.submit("main", input("电脑上开始"), "web");
  await idle(core);
  const first = {
    openid: "A",
    msgId: "same",
    text: "手机继续",
    receivedAt: Date.now(),
  };
  transport.emit(first);
  transport.emit({ ...first, openid: "B", text: "换号追问" });
  transport.emit(first);
  await idle(core);
  core.submit("main", input("终端收尾"), "cli");
  await idle(core);
  await qq.stop();

  assert.deepEqual(
    core.s.all("conversation").map((chat) => chat.id),
    ["main"],
  );
  const users = core.s.messages("main").filter((row) => row.role === "user");
  assert.deepEqual(
    users.map((row) => row.source),
    ["web", "qq", "qq", "cli"],
  );
  assert.ok(histories.get("手机继续")?.includes("回复：电脑上开始"));
  assert.ok(histories.get("换号追问")?.includes("回复：手机继续"));
  assert.ok(histories.get("终端收尾")?.includes("回复：换号追问"));
  assert.deepEqual(transport.sent, [
    {
      openid: "A",
      msgId: "same",
      msgSeq: 1,
      passive: true,
      format: "markdown",
      text: "回复：手机继续",
    },
    {
      openid: "B",
      msgId: "same",
      msgSeq: 1,
      passive: true,
      format: "markdown",
      text: "回复：换号追问",
    },
  ]);
});

test("replayed QQ messages stay deduplicated after restart and different bots have separate IDs", async (ctx) => {
  const { core, restart } = fixture(ctx);
  const transport = new FakeTransport();
  const first = enableQq(core, transport);
  const message = {
    openid: "UserOpenid_A",
    msgId: "1",
    text: "待办 测试",
    receivedAt: Date.now(),
  };
  await first.start();
  transport.emit(message);
  await idle(core);
  await first.stop();
  const next = await restart();
  const second = enableQq(next, transport);
  await second.start();
  transport.emit(message);
  await idle(next);
  assert.equal(next.s.all("task").length, 1);
  assert.equal(transport.sent.length, 1);
  await second.configure({ appId: "another-bot" });
  transport.emit({ ...message, text: "待办 再测试" });
  await idle(next);
  await second.stop();
  assert.equal(next.s.all("task", "main").length, 2);
  assert.equal(transport.sent.length, 2);
});

test("removing a QQ account blocks a late reply without redirecting it", async (ctx) => {
  const { core } = fixture(ctx);
  const transport = new FakeTransport();
  const qq = enableQq(core, transport, { allowedUsers: ["A", "B"] });
  const started = Promise.withResolvers<void>();
  const late = Promise.withResolvers<string>();
  core.runtime.run = async ({ input }) => {
    if (input !== "稍等") return input;
    started.resolve();
    return late.promise;
  };
  await qq.start();
  const request = {
    openid: "A",
    msgId: "m1",
    text: "稍等",
    receivedAt: Date.now(),
  };
  transport.emit(request);
  await started.promise;
  await qq.configure({ allowedUsers: ["B"] });
  late.resolve("私人回复");
  transport.emit({ ...request, openid: "B", text: "继续" });
  await idle(core);
  await qq.stop();
  assert.ok(core.s.messages("main").some((row) => row.text === "私人回复"));
  assert.deepEqual(
    transport.sent.map((m) => [m.openid, m.text]),
    [["B", "继续"]],
  );
});

test("QQ replies to an ordinary message within the 60-minute passive window", async (ctx) => {
  const { core } = fixture(ctx);
  core.runtime.run = async (request) => "回复：" + request.input;
  const transport = new FakeTransport();
  const receivedAt = Date.now() - 10 * 60 * 1000;
  const now = Date.now();
  const qq = enableQq(core, transport, { allowedUsers: ["A"], now: () => now });
  await qq.start();
  transport.emit({
    openid: "A",
    msgId: "late",
    text: "十分钟前的问题",
    receivedAt,
  });
  await idle(core);
  await until(() => transport.sent.length === 1);
  assert.equal(transport.sent[0].passive, true);
  assert.equal(transport.sent[0].msgId, "late");
  assert.equal(transport.sent[0].text, "回复：十分钟前的问题");
  await qq.stop();
});

test("QQ configure applies whitelist changes immediately and rejects invalid entries", async (ctx) => {
  const { core } = fixture(ctx);
  withEnv(ctx, QQ_ALLOWED_USERS_ENV, undefined);
  core.runtime.run = async (request) => "回复：" + request.input;
  const transport = new FakeTransport();
  const qq = enableQq(core, transport, { allowedUsers: ["UserOpenid_A"] });
  await qq.start();
  const updated = await qq.configure({ allowedUsers: ["UserOpenid_B"] });
  assert.deepEqual(updated.allowedUsers, ["UserOpenid_B"]);
  await assert.rejects(
    () => qq.configure({ allowedUsers: ["UserOpenid_B", "UserOpenid_B"] }),
    /重复/,
  );
  transport.emit({
    openid: "UserOpenid_A",
    msgId: "a1",
    text: "旧白名单",
    receivedAt: Date.now(),
  });
  transport.emit({
    openid: "UserOpenid_B",
    msgId: "b1",
    text: "新白名单",
    receivedAt: Date.now(),
  });
  await idle(core);
  await until(() => transport.sent.length === 1);
  assert.equal(transport.sent[0].openid, "UserOpenid_B");
  assert.deepEqual(
    core.s.messages("main").map((row) => row.text),
    ["新白名单", "回复：新白名单"],
  );
  await qq.stop();
});

test("QQ channel keeps only recent unauthorized openids in memory", async (ctx) => {
  const { core } = fixture(ctx);
  withEnv(ctx, QQ_ALLOWED_USERS_ENV, undefined);
  const logs: string[] = [];
  let clock = 10_000;
  const transport = new FakeTransport();
  const qq = enableQq(core, transport, {
    allowedUsers: [],
    now: () => clock,
    logger: {
      info: (line) => logs.push(line),
      error: (line) => logs.push(line),
    },
  });
  await qq.start();
  for (let index = 1; index <= 25; index++) {
    clock += 1000;
    transport.emit({
      openid: `Openid_${index}`,
      msgId: `m${index}`,
      text: `正文_${index}`,
      receivedAt: clock - 10,
    });
  }
  const list = qq.status().unauthorizedOpenids;
  assert.equal(list.length, 20);
  assert.equal(list[0].openid, "Openid_25");
  assert.equal(list[0].receivedAt, 35_000);
  assert.equal(
    list.some((item) => item.openid === "Openid_1"),
    false,
  );
  assert.ok(logs.every((line) => !line.includes("正文_")));
  assert.equal(core.s.all("conversation").length, 1);
  await qq.stop();
});

test("QQ group @ events produce no chats, records or replies", async (ctx) => {
  const { core } = fixture(ctx);
  withEnv(ctx, QQ_ALLOWED_USERS_ENV, undefined);
  core.runtime.run = async (request) => "回复：" + request.input;
  const sent: QqOutgoing[] = [];
  const listeners = new Map<string, (...args: any[]) => void>();
  class FakeBot {
    on(name: string, listener: (...args: any[]) => void) {
      listeners.set(name, listener);
      return this;
    }
    start() {
      listeners.get("connection")?.("connected");
      return new Promise<void>(() => {});
    }
    async stop() {}
  }
  configureCore(core, ["MemberOpenid_1"]);
  const qq = new QqChannel(core, {
    transportFactory: (config) =>
      createSdkTransport(config, {
        load: async () => ({ QQBot: FakeBot }),
        rest: {
          async send(message) {
            sent.push(message);
          },
        },
      }),
    sleep: async () => {},
    logger: silent,
  });
  await qq.start();
  listeners.get("message")?.(
    {},
    {
      kind: "group",
      author: { id: "MemberOpenid_1" },
      content: "<@!bot> 群你好",
      messageId: "g1",
      timestamp: new Date().toISOString(),
      groupOpenid: "GroupOpenid_1",
      mentions: [{ bot: true }],
      raw: {
        id: "g1",
        content: "<@!bot> 群你好",
        group_openid: "GroupOpenid_1",
        author: { member_openid: "MemberOpenid_1" },
      },
      replyTarget: {
        scope: "group",
        targetId: "GroupOpenid_1",
        msgId: "g1",
      },
    },
  );
  await sleep(50);
  await idle(core);
  assert.equal(core.s.all("conversation").length, 1);
  assert.equal(core.s.messages("main").length, 0);
  assert.equal(sent.length, 0);
  await qq.stop();
});


test("QQ channel resumes partially sent replies from the durable outbox after restart", async (ctx) => {
  const { core, restart } = fixture(ctx);
  const longReply = "段落内容。".repeat(500);
  core.runtime.run = async () => longReply;
  configureCore(core, ["A"]);
  class FailingTransport extends FakeTransport {
    private calls = 0;
    override async send(message: QqOutgoing) {
      if (this.calls++ > 0) throw new Error("temporary failure");
      return super.send(message);
    }
  }
  const failing = new FailingTransport();
  const qq = new QqChannel(core, {
    transportFactory: () => failing,
    sleep: async () => {},
    logger: silent,
    limits: { c2cPassive: 20 },
  });
  await qq.start();
  failing.emit({
    openid: "A",
    msgId: "long-partial",
    text: "开始",
    receivedAt: Date.now(),
  });
  await idle(core);
  await until(() =>
    core.s.all("qqDelivery").some((row) => row.status === "failed"),
  );
  const failed = core.s.all("qqDelivery")[0];
  assert.equal(failed.nextChunk, 1);
  assert.equal(failed.sentChunks, 1);
  assert.ok(failed.error);
  assert.equal(failing.sent.length, 1);
  assert.equal(core.s.all("qqSent").length, 0);
  await qq.stop();

  const next = await restart();
  const succeeding = new FakeTransport();
  const resumed = new QqChannel(next, {
    transportFactory: () => succeeding,
    sleep: async () => {},
    logger: silent,
    limits: { c2cPassive: 20 },
  });
  await resumed.start();
  await until(
    () =>
      succeeding.sent.length > 0 &&
      next.s.all("qqSent").length === 1,
  );
  assert.equal(succeeding.sent[0].text, failed.chunks[1]);
  assert.equal(
    failing.sent[0].text + succeeding.sent.map((message) => message.text).join(""),
    longReply,
  );
  const sent = next.s.all("qqSent")[0];
  assert.equal(sent.partial, false);
  assert.equal(sent.chunks, failed.chunks.length);
  await resumed.stop();
});
