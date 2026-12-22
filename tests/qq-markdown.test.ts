import { test } from "node:test";
import assert from "node:assert/strict";
import {
  chunkMarkdown,
  hasMarkdownSyntax,
  planQqMessage,
  toQqMarkdown,
  toQqPlainText,
} from "../apps/server/qq-markdown.ts";
import { QQ_TEXT_LIMIT } from "../apps/server/qq-chunk.ts";
import {
  QqHttpError,
  QqRestClient,
  QQ_TOKEN_URL,
} from "../apps/server/qq-rest.ts";
import { QqChannel } from "../apps/server/qq-channel.ts";
import { fixture, idle } from "./fixture.ts";
import { FakeTransport, configureCore, silent, until } from "./qqFixture.ts";

function mockFetch(
  respond: (body: any, url: string) => Response | Promise<Response>,
) {
  const bodies: any[] = [];
  let tokenCalls = 0;
  const fetchImpl = async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url === QQ_TOKEN_URL) {
      tokenCalls++;
      return new Response(
        JSON.stringify({ access_token: "token-1", expires_in: 7200 }),
        { status: 200 },
      );
    }
    const body = JSON.parse(String(init?.body || "{}"));
    bodies.push(body);
    return respond(body, url);
  };
  return { fetchImpl: fetchImpl as unknown as typeof fetch, bodies, tokenCalls: () => tokenCalls };
}

function client(fetchImpl: typeof fetch) {
  return new QqRestClient({
    appId: "app",
    appSecret: "secret",
    sandbox: false,
    fetchImpl,
    sleep: async () => {},
    now: () => 1000,
    attempts: 1,
  });
}

test("QQ markdown plan keeps supported replies and degrades unsupported blocks", () => {
  assert.equal(hasMarkdownSyntax("普通回复"), false);
  assert.equal(hasMarkdownSyntax("第一行\n第二行"), false);
  assert.equal(
    hasMarkdownSyntax("## 标题\n\n- 第一项\n- 第二项\n\n[文档](https://example.com)"),
    true,
  );
  assert.equal(hasMarkdownSyntax("看代码：\n\n```js\nlet a = 1;\n```"), true);
  assert.equal(hasMarkdownSyntax("| 名称 | 值 |\n| --- | --- |\n| a | 1 |"), true);

  const plain = planQqMessage("普通回复");
  assert.equal(plain.format, "text");
  assert.deepEqual(plain.chunks, ["普通回复"]);

  const markdownText = "## 标题\n\n- 一项\n- 二项\n\n[文档](https://example.com)";
  const markdown = planQqMessage(markdownText);
  assert.equal(markdown.format, "markdown");
  assert.deepEqual(markdown.chunks, [markdownText]);

  const forcedPlain = planQqMessage(markdownText, { markdown: false });
  assert.equal(forcedPlain.format, "text");
  assert.deepEqual(forcedPlain.chunks, [markdownText]);

  const code = planQqMessage("看代码：\n\n```js\n# 注释\nconst a = 1;\n```\n\n结束");
  assert.equal(code.format, "markdown");
  assert.equal(code.chunks.length, 1);
  assert.match(code.chunks[0], /\*\*代码（js）\*\*/);
  assert.match(code.chunks[0], /> \u200B# 注释/);
  assert.match(code.chunks[0], /> const a = 1;/);
  assert.equal(code.chunks[0].includes("```"), false);

  const table = planQqMessage("| 名称 | 值 |\n| --- | --- |\n| a | 1 |\n| b | 2 |");
  assert.equal(table.format, "markdown");
  assert.equal(
    table.chunks[0],
    "- **名称**：a；**值**：1\n- **名称**：b；**值**：2",
  );

  const inlineCode = planQqMessage("运行 `npm test` 即可");
  assert.equal(inlineCode.format, "text");
  assert.deepEqual(inlineCode.chunks, ["运行 npm test 即可"]);

  const mixed = toQqMarkdown(
    "## 总结\n\n**重点**\n\n| 项 | 值 |\n| --- | --- |\n| a | `1` |\n\n```ts\nconst a = 1;\n```",
  );
  assert.match(mixed, /^## 总结/);
  assert.match(mixed, /\*\*重点\*\*/);
  assert.match(mixed, /^- \*\*项\*\*：a；\*\*值\*\*：1$/m);
  assert.match(mixed, /> const a = 1;/);
  assert.equal(/```|\|\s*---/.test(mixed), false);

  const plainFallback = toQqPlainText(
    toQqMarkdown(
      "## 总结\n\n- **一项**\n\n[文档](https://example.com)\n\n> const a = 1;",
    ),
  );
  assert.equal(
    plainFallback,
    "总结\n\n• 一项\n\n文档（https://example.com）\n\nconst a = 1;",
  );
});

test("QQ markdown chunking respects limits, boundaries and inline syntax", () => {
  assert.deepEqual(chunkMarkdown(""), []);
  assert.deepEqual(chunkMarkdown("短文本"), ["短文本"]);
  const paragraphs = Array.from(
    { length: 20 },
    (_, index) => `## 小节 ${index}\n\n- 第 ${index} 项的说明文字。`,
  ).join("\n\n");
  const chunks = chunkMarkdown(paragraphs, 120);
  assert.ok(chunks.length > 1);
  assert.equal(chunks.join(""), paragraphs);
  assert.ok(chunks.every((chunk) => Array.from(chunk).length <= 120));
  assert.ok(chunks.slice(0, -1).every((chunk) => chunk.endsWith("\n\n")));
  const link = `第一段说明文字\n查看 [文档](https://example.com/a) 的说明`;
  const pieces = chunkMarkdown(link, 30);
  assert.equal(pieces.join(""), link);
  assert.ok(pieces.some((piece) => piece.includes("[文档](https://example.com/a)")));
  const inline = "`" + "x".repeat(80) + "` 后续说明";
  const parts = chunkMarkdown(inline, 40);
  assert.equal(parts.join(""), inline);
});

test("QQ REST client sends markdown bodies and falls back to text when rejected", async () => {
  let rejections = 1;
  const mock = mockFetch((body) => {
    if (body.msg_type === 2 && rejections > 0) {
      rejections--;
      return new Response(
        JSON.stringify({ code: 40034011, message: "无效的markdown内容" }),
        { status: 400 },
      );
    }
    return new Response(JSON.stringify({ id: "ok" }), { status: 200 });
  });
  const rest = client(mock.fetchImpl);
  await rest.send({
    openid: "user-a",
    text: "## 标题\n\n**重点**",
    format: "markdown",
    msgId: "m1",
    msgSeq: 1,
    passive: true,
  });
  assert.equal(mock.bodies.length, 2);
  assert.deepEqual(mock.bodies[0], {
    markdown: { content: "## 标题\n\n**重点**" },
    msg_type: 2,
    msg_id: "m1",
    msg_seq: 1,
  });
  assert.equal("content" in mock.bodies[0], false);
  assert.deepEqual(mock.bodies[1], {
    content: "标题\n\n重点",
    msg_type: 0,
    msg_id: "m1",
    msg_seq: 1,
  });
  assert.equal(mock.tokenCalls(), 1);
});

test("QQ long replies with tables and code send markdown payloads within the chunk limit", async () => {
  const mock = mockFetch(() =>
    new Response(JSON.stringify({ id: "ok" }), { status: 200 }),
  );
  const rest = client(mock.fetchImpl);
  const longReply = [
    "## 总结",
    "",
    "**要点**",
    "",
    "| 模块 | 状态 |",
    "| --- | --- |",
    "| QQ | 完成 |",
    "| Web | 进行中 |",
    "",
    "```ts",
    "const ok = true;",
    "```",
    "",
    ...Array.from({ length: 30 }, (_, index) => `- 第 ${index} 项说明文字。`),
  ].join("\n");
  const plan = planQqMessage(longReply, { limit: 200 });
  assert.equal(plan.format, "markdown");
  assert.ok(plan.chunks.length > 1);
  assert.ok(
    plan.chunks.every((chunk) => Array.from(chunk).length <= 200),
  );
  for (let index = 0; index < plan.chunks.length; index++) {
    await rest.send({
      openid: "user-a",
      text: plan.chunks[index],
      format: plan.format,
      msgId: "m1",
      msgSeq: index + 1,
      passive: true,
    });
  }
  assert.equal(mock.bodies.length, plan.chunks.length);
  assert.ok(mock.bodies.every((body) => body.msg_type === 2));
  assert.ok(
    mock.bodies.every(
      (body) => typeof body.markdown?.content === "string",
    ),
  );
  assert.ok(mock.bodies.every((body) => !("content" in body)));
  assert.ok(
    mock.bodies.every(
      (body) => !/```|\|\s*---/.test(body.markdown.content),
    ),
  );
  assert.ok(
    mock.bodies.some((body) => body.markdown.content.includes("**模块**：QQ")),
  );
  assert.ok(
    mock.bodies.some((body) =>
      body.markdown.content.includes("> const ok = true;"),
    ),
  );
  assert.ok(
    mock.bodies.some((body) => body.markdown.content.startsWith("## 总结")),
  );
});

test("QQ REST client remembers missing markdown permission and keeps other errors", async () => {
  const permission = mockFetch((body) => {
    if (body.msg_type === 2)
      return new Response(
        JSON.stringify({ code: 40034127, message: "无markdown模板权限" }),
        { status: 400 },
      );
    return new Response(JSON.stringify({ id: "ok" }), { status: 200 });
  });
  const rest = client(permission.fetchImpl);
  await rest.send({
    openid: "user-a",
    text: "## 第一次",
    format: "markdown",
    msgSeq: 1,
    passive: false,
  });
  await rest.send({
    openid: "user-a",
    text: "## 第二次",
    format: "markdown",
    msgSeq: 2,
    passive: false,
  });
  assert.deepEqual(
    permission.bodies.map((body) => body.msg_type),
    [2, 0, 0],
  );
  assert.equal(permission.bodies[1].content, "第一次");
  assert.equal(permission.bodies[2].content, "第二次");

  const expired = mockFetch(
    () =>
      new Response(
        JSON.stringify({ code: 40034005, message: "回复消息msg_id已过期" }),
        { status: 400 },
      ),
  );
  await assert.rejects(
    () =>
      client(expired.fetchImpl).send({
        openid: "user-a",
        text: "## 标题",
        format: "markdown",
        msgId: "old",
        msgSeq: 1,
        passive: true,
      }),
    (error: unknown) =>
      error instanceof QqHttpError && error.status === 400,
  );
  assert.equal(expired.bodies.length, 1);
});

test("QQ channel sends assistant replies as markdown and keeps notices as text", async (ctx) => {
  const { core } = fixture(ctx);
  core.runtime.run = async (request) => {
    if (request.input === "排版")
      return "## 总结\n\n- **第一项**\n- 第二项\n\n查看 [文档](https://example.com)";
    if (request.input === "代码")
      return "改动如下：\n\n```js\nconsole.log(1);\n```";
    if (request.input === "表格")
      return "| 名称 | 值 |\n| --- | --- |\n| a | 1 |";
    if (request.input === "审批")
      return (await request.permission({ title: "标题", kind: "delete", rawInput: {} })) ? "通过" : "拒绝";
    return "完成";
  };
  const transport = new FakeTransport();
  configureCore(core, ["A"]);
  const qq = new QqChannel(core, {
    transportFactory: () => transport,
    sleep: async () => {},
    logger: silent,
    limits: { c2cPassive: 20, passiveWindowMs: 60 * 60 * 1000 },
  });
  await qq.start();

  const send = async (msgId: string, text: string) => {
    transport.emit({ openid: "A", msgId, text, receivedAt: Date.now() });
    await idle(core);
    await until(() =>
      transport.sent.some((message) => message.msgId === msgId),
    );
  };
  await send("md", "排版");
  const markdown = transport.sent.find((message) => message.msgId === "md")!;
  assert.equal(markdown.format, "markdown");
  assert.match(markdown.text, /^## 总结/);

  await send("code", "代码");
  const code = transport.sent.find((message) => message.msgId === "code")!;
  assert.equal(code.format, "markdown");
  assert.match(code.text, /> console\.log\(1\);/);
  assert.equal(code.text.includes("```"), false);

  await send("table", "表格");
  const table = transport.sent.find((message) => message.msgId === "table")!;
  assert.equal(table.format, "markdown");
  assert.match(table.text, /^- \*\*名称\*\*：a；\*\*值\*\*：1$/m);

  transport.sent.length = 0;
  transport.emit({ openid: "A", msgId: "ask", text: "审批", receivedAt: Date.now() });
  await until(() => transport.sent.length === 1);
  const reminder = transport.sent[0];
  assert.equal(reminder.format, "text");
  assert.match(reminder.text, /待审批/);
  const [approval] = core.s.byStatus("approval", "pending");
  await core.decide(approval.id, false, approval.hash, approval.revision);
  await idle(core);
  await until(() => transport.sent.length === 2);
  assert.equal(transport.sent[1].format, "text");
  await qq.stop();
});

test("QQ channel chunks long markdown replies at safe boundaries", async (ctx) => {
  const { core } = fixture(ctx);
  const reply = Array.from(
    { length: 60 },
    (_, index) => `## 小节 ${index}\n\n- 第 ${index} 项说明文字，用于填充长度。`,
  ).join("\n\n");
  core.runtime.run = async () => reply;
  const transport = new FakeTransport();
  configureCore(core, ["A"]);
  const qq = new QqChannel(core, {
    transportFactory: () => transport,
    sleep: async () => {},
    logger: silent,
    limits: { c2cPassive: 20, passiveWindowMs: 60 * 60 * 1000 },
  });
  await qq.start();
  transport.emit({ openid: "A", msgId: "long", text: "长回复", receivedAt: Date.now() });
  await idle(core);
  await until(() => transport.sent.length > 1);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.ok(transport.sent.length > 1);
  assert.ok(transport.sent.length <= 4);
  assert.ok(transport.sent.every((message) => message.format === "markdown"));
  assert.ok(
    transport.sent.every(
      (message) => Array.from(message.text).length <= QQ_TEXT_LIMIT,
    ),
  );
  assert.equal(
    transport.sent.map((message) => message.text).join(""),
    toQqMarkdown(reply),
  );
  const sent = core.s.all("qqSent");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].partial, false);
  await qq.stop();
});
