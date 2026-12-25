import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { QqChannel } from "../packages/qq/channel.ts";
import { normalizeSdkMessage } from "../packages/qq/sdk.ts";
import { QqRestClient } from "../packages/qq/rest.ts";
import { qqMediaFileType } from "../packages/qq/media.ts";
import { fixture, idle } from "./fixture.ts";
import { FakeTransport, until } from "./qqFixture.ts";

test("normalizeSdkMessage accepts image-only and file attachments and normalizes protocol-relative URLs", () => {
  const incoming = normalizeSdkMessage(
    {
      kind: "c2c",
      content: "",
      messageId: "m-img-1",
      timestamp: 1700000000,
      author: { id: "user-1" },
      replyTarget: { scope: "c2c", targetId: "user-1", msgId: "m-img-1" },
      attachments: [
        {
          content_type: "image/png",
          url: "//multimedia.nt.qq.com.cn/download/pic.png",
          size: 1234,
        },
        {
          content_type: "application/pdf",
          url: "https://multimedia.nt.qq.com.cn/download/raw",
          filename: "季度报告.pdf",
          size: 4096,
        },
      ],
    },
    1000,
  );
  assert.ok(incoming);
  assert.equal(incoming.text, "");
  assert.equal(incoming.attachments?.length, 2);
  assert.deepEqual(incoming.attachments?.[0], {
    url: "https://multimedia.nt.qq.com.cn/download/pic.png",
    contentType: "image/png",
    filename: "pic.png",
    size: 1234,
  });
  assert.deepEqual(incoming.attachments?.[1], {
    url: "https://multimedia.nt.qq.com.cn/download/raw",
    contentType: "application/pdf",
    filename: "季度报告.pdf",
    size: 4096,
  });
});

test("qqMediaFileType classifies images, mp4 video, silk voice and generic files", () => {
  assert.equal(qqMediaFileType("photo.PNG"), 1);
  assert.equal(qqMediaFileType("clip.mp4"), 2);
  assert.equal(qqMediaFileType("note.silk"), 3);
  assert.equal(qqMediaFileType("report.pdf"), 4);
  assert.equal(qqMediaFileType("notes.md"), 4);
});

test("QqRestClient uploads media to /files and sends msg_type=7 with file_info", async (ctx) => {
  const dir = mkdtempSync(join(tmpdir(), "suo-qq-media-"));
  ctx.after(() => rmSync(dir, { recursive: true, force: true }));
  const pngPath = join(dir, "chart.png");
  const pdfPath = join(dir, "report.pdf");
  const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]);
  const pdfBytes = Buffer.from("%PDF-1.4\nhello");
  writeFileSync(pngPath, pngBytes);
  writeFileSync(pdfPath, pdfBytes);

  const calls: Array<{ url: string; body: any }> = [];
  const rest = new QqRestClient({
    appId: "100",
    appSecret: "sec",
    sandbox: true,
    sleep: async () => {},
    fetchImpl: (async (url: string | URL, init?: RequestInit) => {
      const target = String(url);
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ url: target, body });
      if (target.endsWith("/getAppAccessToken"))
        return new Response(
          JSON.stringify({ access_token: "tok", expires_in: 7200 }),
          { status: 200 },
        );
      if (target.endsWith("/files"))
        return new Response(
          JSON.stringify({
            file_uuid: "uuid-1",
            file_info: "file-info-" + body.file_type,
            ttl: 3600,
          }),
          { status: 200 },
        );
      return new Response(
        JSON.stringify({ id: "sent-1", ext_info: { ref_idx: "ref-7" } }),
        { status: 200 },
      );
    }) as typeof fetch,
  });

  const imgRef = await rest.send({
    openid: "u1",
    text: "",
    media: { fileType: 1, filePath: pngPath, fileName: "chart.png" },
    msgId: "m1",
    msgSeq: 2,
    passive: true,
  });
  assert.equal(imgRef, "ref-7");

  await rest.send({
    openid: "u1",
    text: "",
    media: { fileType: 4, filePath: pdfPath, fileName: "季度:报告.pdf" },
    msgId: "m1",
    msgSeq: 3,
    passive: true,
  });

  const uploadImg = calls.find((c) => c.url.endsWith("/v2/users/u1/files") && c.body.file_type === 1)!;
  assert.equal(uploadImg.body.srv_send_msg, false);
  assert.equal(uploadImg.body.file_data, pngBytes.toString("base64"));
  assert.equal(uploadImg.body.file_name, undefined);

  const sendImg = calls.find((c) => c.url.endsWith("/v2/users/u1/messages") && c.body.msg_seq === 2)!;
  assert.deepEqual(sendImg.body, {
    msg_type: 7,
    media: { file_info: "file-info-1" },
    msg_id: "m1",
    msg_seq: 2,
  });

  const uploadPdf = calls.find((c) => c.url.endsWith("/v2/users/u1/files") && c.body.file_type === 4)!;
  assert.equal(uploadPdf.body.file_data, pdfBytes.toString("base64"));
  assert.equal(uploadPdf.body.file_name, "季度_报告.pdf");

  const sendPdf = calls.find((c) => c.url.endsWith("/v2/users/u1/messages") && c.body.msg_seq === 3)!;
  assert.deepEqual(sendPdf.body, {
    msg_type: 7,
    media: { file_info: "file-info-4" },
    msg_id: "m1",
    msg_seq: 3,
  });
});

test("QQ channel downloads inbound attachments and delivers generated files back to QQ", async (ctx) => {
  const { core } = fixture(ctx);
  const transport = new FakeTransport();
  let downloads = 0;
  const inboundBytes = Buffer.from("hello from qq image");

  const qq = new QqChannel(core, {
    transportFactory: () => transport,
    sleep: async () => {},
    logger: { info() {}, error() {} },
    fetchImpl: (async (url: string | URL) => {
      downloads++;
      if (String(url).includes("ok.png"))
        return new Response(inboundBytes, {
          status: 200,
          headers: { "content-length": String(inboundBytes.length) },
        });
      return new Response("not found", { status: 404 });
    }) as typeof fetch,
  });
  await qq.configure({
    enabled: true,
    appId: "100",
    appSecret: "sec",
    sandbox: true,
    allowedUsers: ["A"],
  });

  const receivedFiles: Array<{ id: string; title: string }> = [];
  core.runtime.run = async (request) => {
    for (const file of request.context.files ?? [])
      receivedFiles.push({ id: file.id, title: file.title });
    const generated = core.conversations.file(
      "main",
      "summary.md",
      Buffer.from("# 摘要\n已处理图片"),
      true,
    );
    core.s.patch(generated.id, { runId: request.runId });
    const chart = core.conversations.file(
      "main",
      "chart.png",
      Buffer.from([0x89, 0x50, 0x4e, 0x47]),
      true,
    );
    core.s.patch(chart.id, { runId: request.runId });
    return "已收到并生成结果";
  };

  // Emit an image-only message (with one valid and one failing attachment), plus a duplicate replay.
  const event = {
    openid: "A",
    msgId: "m-attach",
    text: "",
    attachments: [
      {
        url: "https://multimedia.nt.qq.com.cn/ok.png",
        contentType: "image/png",
        filename: "ok.png",
      },
      {
        url: "https://multimedia.nt.qq.com.cn/missing.pdf",
        contentType: "application/pdf",
        filename: "missing.pdf",
      },
    ],
    receivedAt: Date.now(),
  };
  transport.emit(event);
  await until(() => transport.sent.length === 3);
  await idle(core);
  transport.emit(event);
  await idle(core);

  assert.equal(downloads, 2);
  assert.equal(receivedFiles.length, 1);
  assert.equal(receivedFiles[0].title, "ok.png");
  assert.deepEqual(
    readFileSync(core.conversations.path(receivedFiles[0].id)),
    inboundBytes,
  );
  const userMessage = core.s.messages("main").find((m) => m.role === "user")!;
  assert.match(userMessage.text, /附件下载失败：missing\.pdf/);

  assert.equal(transport.sent.length, 3);
  assert.equal(transport.sent[0].text, "已收到并生成结果");
  assert.equal(transport.sent[0].format, "markdown");
  assert.equal(transport.sent[0].msgId, "m-attach");
  assert.equal(transport.sent[0].msgSeq, 1);

  const mediaSent = transport.sent.slice(1);
  assert.deepEqual(
    mediaSent.map((m) => [m.msgId, m.msgSeq]),
    [
      ["m-attach", 2],
      ["m-attach", 3],
    ],
  );
  assert.deepEqual(
    mediaSent
      .map((m) => [m.media?.fileName, m.media?.fileType])
      .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
    [
      ["chart.png", 1],
      ["summary.md", 4],
    ],
  );

  await qq.stop();
});
