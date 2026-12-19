import { test } from "node:test";
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { setup } from "./server.ts";
import { FakeTransport, withEnv } from "./qqFixture.ts";

test("QQ settings route manages whitelist and exposes only unauthorized openids", async (ctx) => {
  const { url, core } = await setup(ctx);
  withEnv(ctx, "QQBOT_ALLOWED_USER_IDS", undefined);
  const post = (body: unknown) =>
    fetch(url + "/channels/qq", {
      method: "POST",
      headers: { "content-type": "application/json", "x-suo": "1" },
      body: JSON.stringify(body),
    });
  const get = () =>
    fetch(url + "/channels/qq").then((r) => r.json()) as Promise<any>;

  const first = await post({
    enabled: false,
    appId: "123456",
    appSecret: "route-secret",
    sandbox: true,
    allowedUsers: ["Openid_One"],
  });
  assert.equal(first.status, 200);
  const data = (await first.json()) as any;
  assert.deepEqual(data.allowedUsers, ["Openid_One"]);
  assert.equal(data.allowedUsersSource, "local");
  assert.deepEqual(data.unauthorizedOpenids, []);
  assert.equal("appSecret" in data, false);
  assert.equal(JSON.stringify(data).includes("route-secret"), false);

  assert.equal(
    (await post({ allowedUsers: ["Openid_One", "Openid_Two"] })).status,
    200,
  );
  assert.deepEqual((await get()).allowedUsers, ["Openid_One", "Openid_Two"]);
  assert.equal((await post({ allowedUsers: ["Openid_Two"] })).status, 200);
  const loaded = await get();
  assert.deepEqual(loaded.allowedUsers, ["Openid_Two"]);
  assert.equal(loaded.configured, true);
  assert.equal(JSON.stringify(loaded).includes("route-secret"), false);

  for (const [body, pattern] of [
    [{ allowedUsers: [" "] }, /不能为空/],
    [{ allowedUsers: ["A", "A"] }, /重复/],
    [{ allowedUsers: ["bad openid"] }, /格式无效/],
  ] as const) {
    const response = await post(body);
    assert.equal(response.status, 422);
    assert.match(((await response.json()) as any).message, pattern);
  }
  assert.deepEqual((await get()).allowedUsers, ["Openid_Two"]);

  const transport = new FakeTransport();
  const qq = core.channels.qq as any;
  qq.transportFactory = () => transport;
  qq.log = { info() {}, error() {} };
  qq.sleep = async () => {};
  const enabled = await post({ enabled: true });
  assert.equal(enabled.status, 200);
  assert.equal(transport.handlers !== undefined, true);

  transport.emit({
    openid: "IntruderOpenid",
    msgId: "intruder-1",
    text: "机密正文",
    receivedAt: Date.now(),
  });
  await sleep(30);
  const afterIntruder = await get();
  assert.equal(afterIntruder.unauthorizedOpenids.length, 1);
  assert.equal(afterIntruder.unauthorizedOpenids[0].openid, "IntruderOpenid");
  assert.equal(
    typeof afterIntruder.unauthorizedOpenids[0].receivedAt,
    "number",
  );
  assert.equal(JSON.stringify(afterIntruder).includes("机密正文"), false);
  assert.equal(transport.sent.length, 0);
  const chats = (await fetch(url + "/conversations").then((r) =>
    r.json(),
  )) as any[];
  assert.equal(chats.length, 1);
  assert.equal(chats[0].id, "main");

  assert.equal((await post({ allowedUsers: ["IntruderOpenid"] })).status, 200);
  assert.deepEqual((await get()).allowedUsers, ["IntruderOpenid"]);
});
