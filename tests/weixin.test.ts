import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { fixture } from "./fixture.ts";
import {
  extractWeixinIds,
  ITEM_TYPE_TEXT,
  MSG_TYPE_USER,
  parseWeixinJson,
  STALE_TOKEN_ERRCODE,
} from "../packages/weixin/ilink.ts";
import {
  decryptAesEcb,
  encryptAesEcb,
  parseAesKey,
} from "../packages/weixin/media.ts";
import {
  acceptWeixinMessage,
  chunkWeixinText,
  markdownToWeixinText,
} from "../packages/weixin/messages.ts";
import {
  loadWeixinContextTokens,
  saveWeixinCredentials,
  WeixinRecentTexts,
} from "../packages/weixin/state.ts";
import { WeixinChannel } from "../packages/weixin/channel.ts";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(
    typeof body === "string" ? body : JSON.stringify(body),
    { status, headers: { "content-type": "application/json" } },
  );
}

test("parseWeixinJson preserves uint64 message IDs past 2^53 without rounding", () => {
  const raw =
    '{"msgs":[{"message_id":9223372036854775807,"svr_id":90071992547409931,"text":"hi"}]}';
  const parsed = parseWeixinJson(raw) as {
    msgs: Array<Record<string, unknown>>;
  };
  assert.equal(parsed.msgs[0].message_id, "9223372036854775807");
  assert.equal(parsed.msgs[0].svr_id, "90071992547409931");
  assert.deepEqual(extractWeixinIds(parsed.msgs[0]), [
    "90071992547409931",
    "9223372036854775807",
  ]);
});

test("AES-128-ECB media encryption round-trips across hex, raw base64 and base64-of-hex keys", () => {
  const key = randomBytes(16);
  const hex = key.toString("hex");
  const b64Raw = key.toString("base64");
  const b64OfHex = Buffer.from(hex, "utf8").toString("base64");

  assert.deepEqual(parseAesKey(hex), key);
  assert.deepEqual(parseAesKey(b64Raw), key);
  assert.deepEqual(parseAesKey(b64OfHex), key);

  const plaintext = Buffer.from("hello weixin encrypted media payload");
  const encrypted = encryptAesEcb(plaintext, key);
  assert.notDeepEqual(encrypted, plaintext);
  assert.deepEqual(decryptAesEcb(encrypted, key), plaintext);
});

test("markdownToWeixinText and chunkWeixinText format readable plain text chunks", () => {
  const plain = markdownToWeixinText(
    "## 标题\n\n这是**加粗**和 [链接](https://example.com) 以及 `code`。\n\n```ts\nconst x = 1;\n```",
  );
  assert.equal(
    plain,
    "标题\n\n这是加粗和 链接 (https://example.com) 以及 code。\n\nconst x = 1;",
  );
  const chunks = chunkWeixinText("a".repeat(50) + "\n\n" + "b".repeat(50), 60);
  assert.equal(chunks.length, 2);
  assert.equal(chunks[0], "a".repeat(50));
  assert.equal(chunks[1], "b".repeat(50));
});

test("acceptWeixinMessage deduplicates deliveries, resolves quotes by uint64 ID, and handles approvals", async (t) => {
  const { core } = fixture(t);
  const recent = new WeixinRecentTexts(core.s);
  recent.remember(["90071992547409931"], "之前发送的原始消息");

  const msg = {
    message_id: "90071992547409999",
    message_type: MSG_TYPE_USER,
    from_user_id: "wx_user_1",
    context_token: "ctx_1",
    item_list: [
      {
        type: ITEM_TYPE_TEXT,
        text_item: { text: "帮我继续这个" },
        ref_msg: { svr_id: "90071992547409931" },
      },
    ],
  };

  const first = await acceptWeixinMessage(core, "bot_1", msg, recent);
  assert.ok(first.submittedMessageId);
  const stored = core.s.msg(first.submittedMessageId);
  assert.equal(stored.source, "weixin");
  assert.match(stored.text, /> 引用：之前发送的原始消息/);
  assert.match(stored.text, /帮我继续这个/);

  // Redelivery of the exact same message is ignored
  const dup = await acceptWeixinMessage(core, "bot_1", msg, recent);
  assert.equal(dup.duplicate, true);

  // Pending approval can be approved directly by replying "同意"
  const approval = core.s.put("approval", {
    conversationId: "main",
    title: "删除旧备份",
    status: "pending",
    hash: "h1",
  });
  let decided: { id: string; allow: boolean } | undefined;
  core.decide = (async (id: string, allow: boolean) => {
    decided = { id, allow };
    core.s.patch(id, { status: allow ? "approved" : "denied" });
    return { allowed: allow };
  }) as typeof core.decide;

  const reply = await acceptWeixinMessage(
    core,
    "bot_1",
    {
      message_id: "90071992547410000",
      message_type: MSG_TYPE_USER,
      from_user_id: "wx_user_1",
      item_list: [{ type: ITEM_TYPE_TEXT, text_item: { text: "同意" } }],
    },
    recent,
  );
  assert.deepEqual(decided, { id: approval.id, allow: true });
  assert.match(reply.directReply ?? "", /已同意：删除旧备份/);
});

test("WeixinChannel completes QR login, saves encrypted token, handles stale context fallback and logout", async (t) => {
  const { core } = fixture(t);
  let qrPollCount = 0;
  let sendAttempts = 0;
  const sentTokens: string[] = [];
  let updatesDone = false;

  const mockFetch = (async (
    input: string | URL | Request,
    init?: RequestInit,
  ) => {
    const url = String(input);
    if (url.includes("/ilink/bot/get_bot_qrcode")) {
      return jsonResponse({
        ret: 0,
        qrcode: "qr_tok_1",
        qrcode_img_content: "https://liteapp.weixin.qq.com/q/test",
      });
    }
    if (url.includes("/ilink/bot/get_qrcode_status")) {
      qrPollCount++;
      if (qrPollCount === 1) return jsonResponse({ status: "scaned" });
      return jsonResponse({
        status: "confirmed",
        bot_token: "secret_bot_token_123",
        baseurl: "https://ilinkai.weixin.qq.com",
        ilink_bot_id: "bot_abc",
        ilink_user_id: "owner_wx",
      });
    }
    if (url.includes("/ilink/bot/getupdates")) {
      if (!updatesDone) {
        updatesDone = true;
        return jsonResponse({
          errcode: 0,
          get_updates_buf: "cursor_2",
          msgs: [
            {
              message_id: "10001",
              message_type: MSG_TYPE_USER,
              from_user_id: "owner_wx",
              context_token: "stale_ctx_tok",
              item_list: [{ type: ITEM_TYPE_TEXT, text_item: { text: "待审批" } }],
            },
          ],
        });
      }
      // Hold subsequent poll until aborted
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () =>
          reject(Object.assign(new Error("aborted"), { name: "AbortError" })),
        );
      });
    }
    if (url.includes("/ilink/bot/sendmessage")) {
      const body = JSON.parse(String(init?.body ?? "{}"));
      sentTokens.push(body.msg.context_token);
      sendAttempts++;
      if (sendAttempts === 1) {
        // Simulate expired context_token (-2) -> channel should drop token and retry with ""
        return jsonResponse({ ret: -2, errmsg: "prepare failed" });
      }
      return jsonResponse({ ret: 0, errcode: 0 });
    }
    return jsonResponse({ ret: 0 });
  }) as typeof fetch;

  const channel = new WeixinChannel(core, {
    fetchImpl: mockFetch,
    sleep: async () => {},
    renderQr: async () => "data:image/png;base64,stub",
    logger: { info: () => {}, error: () => {} },
  });
  t.after(() => channel.stop());

  const started = await channel.startLogin();
  assert.equal(started.login.state, "waiting");
  assert.equal(started.login.qrDataUrl, "data:image/png;base64,stub");

  // Wait for login poll + first getupdates + stale context retry sendmessage
  for (let i = 0; i < 40 && sendAttempts < 2; i++) {
    await new Promise((r) => setTimeout(r, 15));
  }

  const st = channel.status();
  assert.equal(st.configured, true);
  assert.equal(st.connected, true);
  assert.equal(st.botId, "bot_abc");
  assert.deepEqual(st.allowedUsers, ["owner_wx"]);
  assert.deepEqual(sentTokens, ["stale_ctx_tok", ""]);
  assert.equal(loadWeixinContextTokens(core.s).has("owner_wx"), false);

  const afterLogout = await channel.logout();
  assert.equal(afterLogout.configured, false);
  assert.equal(afterLogout.enabled, false);
  assert.equal(afterLogout.connected, false);
});

test("WeixinChannel pauses polling on -14 stale bot token without spinning", async (t) => {
  const { core } = fixture(t);
  saveWeixinCredentials(core.s, core.runtime.credentials, {
    botToken: "old_tok",
    baseUrl: "https://ilinkai.weixin.qq.com",
    botId: "bot_stale",
    userId: "owner_wx",
  });

  let polls = 0;
  let paused = false;
  const channel = new WeixinChannel(core, {
    fetchImpl: (async () => {
      polls++;
      return jsonResponse({ errcode: STALE_TOKEN_ERRCODE, errmsg: "stale" });
    }) as typeof fetch,
    sleep: async (_ms, signal) => {
      paused = true;
      await new Promise<void>((resolve) => {
        if (signal?.aborted) return resolve();
        signal?.addEventListener("abort", () => resolve(), { once: true });
      });
    },
    logger: { info: () => {}, error: () => {} },
  });
  t.after(() => channel.stop());

  await channel.start();
  for (let i = 0; i < 20 && !paused; i++) {
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.equal(polls, 1);
  assert.equal(channel.status().tokenStale, true);
  assert.equal(channel.status().connected, false);
});
