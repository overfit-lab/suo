import { test } from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./fixture.ts";
import { registry } from "./tools.ts";
import {
  composeEmailMessage,
  parseEmailMessage,
} from "../packages/email/codec.ts";
import type { EmailBackend } from "../packages/email/client.ts";
import { ensure } from "../packages/storage/index.ts";

function createFakeEmailBackend() {
  const folders = new Map<
    string,
    {
      uidValidity: number;
      nextUid: number;
      messages: Map<number, { seen: boolean; raw: Buffer }>;
    }
  >();
  folders.set("INBOX", {
    uidValidity: 42,
    nextUid: 102,
    messages: new Map([
      [
        101,
        {
          seen: false,
          raw: Buffer.from(
            [
              "From: Alice <alice@example.com>",
              "To: owner@example.com",
              "Subject: =?UTF-8?B?5L2g5aW9?=",
              "Date: Mon, 21 Dec 2026 10:00:00 +0000",
              "Message-ID: <m101@example.com>",
              'Content-Type: text/plain; charset="utf-8"',
              "",
              "Hello from Alice.",
            ].join("\r\n"),
            "utf8",
          ),
        },
      ],
    ]),
  });
  folders.set("Archive", { uidValidity: 7, nextUid: 1, messages: new Map() });
  folders.set("Sent", { uidValidity: 8, nextUid: 1, messages: new Map() });
  folders.set("Drafts", { uidValidity: 9, nextUid: 1, messages: new Map() });

  const sent: { from: string; to: string[]; raw: Buffer }[] = [];

  const backend: EmailBackend = {
    async verify() {},
    async listFolders() {
      return [...folders.keys()].map((name) => ({ name, flags: [] }));
    },
    async search(_cfg, folder, query, limit) {
      const box = folders.get(folder);
      ensure(box, `Folder not found: ${folder}`, 404);
      const q = query.toLowerCase();
      const matched = [...box.messages.entries()]
        .filter(([, m]) => !q || m.raw.toString("utf8").toLowerCase().includes(q))
        .sort((a, b) => a[0] - b[0]);
      const newest = matched.slice(-limit).reverse();
      return {
        uidValidity: box.uidValidity,
        found: matched.length,
        messages: newest.map(([uid, m]) => ({ uid, seen: m.seen, raw: m.raw })),
      };
    },
    async fetchOne(_cfg, folder, validity, uid) {
      const box = folders.get(folder);
      ensure(box && box.uidValidity === validity, "Folder changed", 409);
      const entry = box.messages.get(uid);
      return entry ? { uid, seen: entry.seen, raw: entry.raw } : undefined;
    },
    async markRead(_cfg, folder, validity, uid, read) {
      const box = folders.get(folder);
      ensure(box && box.uidValidity === validity, "Folder changed", 409);
      const entry = box.messages.get(uid);
      if (entry) entry.seen = read;
    },
    async moveFolder(_cfg, folder, validity, uid, destination) {
      const src = folders.get(folder);
      const dst = folders.get(destination);
      ensure(src && src.uidValidity === validity && dst, "Folder changed", 409);
      const entry = src.messages.get(uid);
      if (entry) {
        src.messages.delete(uid);
        dst.messages.set(dst.nextUid++, entry);
      }
    },
    async appendDraft(_cfg, raw) {
      const drafts = folders.get("Drafts")!;
      drafts.messages.set(drafts.nextUid++, { seen: true, raw });
    },
    async pollFolder(_cfg, folder, previous, batchLimit) {
      const box = folders.get(folder)!;
      if (!previous) {
        return {
          uidValidity: box.uidValidity,
          uidNext: box.nextUid,
          messages: [],
        };
      }
      const [oldValidity, oldWatermark] = previous;
      const watermark = oldValidity === box.uidValidity ? oldWatermark : 0;
      const pending = [...box.messages.entries()]
        .filter(([uid]) => uid > watermark)
        .sort((a, b) => a[0] - b[0])
        .slice(0, batchLimit);
      return {
        uidValidity: box.uidValidity,
        uidNext: box.nextUid,
        messages: pending.map(([uid, m]) => ({ uid, seen: m.seen, raw: m.raw })),
      };
    },
    async sendMail(_cfg, envelope, raw) {
      sent.push({ from: envelope.from, to: envelope.to, raw });
    },
  };

  return { folders, sent, backend };
}

test("MIME parser and composer handle Unicode, multipart HTML, attachments, and multiple recipients", async () => {
  const multipart = Buffer.from(
    [
      "From: Bob <bob@example.com>",
      "To: Alice <alice@example.com>, carol@example.com",
      "Subject: =?UTF-8?B?5rWL6K+V6YKu5Lu2?=",
      'Content-Type: multipart/mixed; boundary="b1"',
      "",
      "--b1",
      'Content-Type: text/html; charset="utf-8"',
      "",
      "<p>Hello <b>HTML</b></p>",
      "--b1",
      'Content-Type: application/pdf; name="report.pdf"',
      'Content-Disposition: attachment; filename="report.pdf"',
      "Content-Transfer-Encoding: base64",
      "",
      Buffer.from("PDFDATA").toString("base64"),
      "--b1--",
    ].join("\r\n"),
    "utf8",
  );
  const parsed = await parseEmailMessage(multipart);
  assert.equal(parsed.subject, "测试邮件");
  assert.equal(parsed.body, "Hello HTML");
  assert.equal(parsed.attachments.length, 1);
  assert.equal(parsed.attachments[0].name, "report.pdf");

  const composed = await composeEmailMessage({
    from: "owner@example.com",
    to: "Bob <bob@example.com>, carol@example.com",
    cc: "dave@example.com",
    subject: "Re: 测试",
    body: "收到，谢谢！",
    inReplyTo: "<m1@example.com>",
    references: "<m0@example.com> <m1@example.com>",
  });
  const reparsed = await parseEmailMessage(composed.raw);
  assert.equal(reparsed.subject, "Re: 测试");
  assert.equal(reparsed.body, "收到，谢谢！");
  assert.match(reparsed.to, /bob@example\.com/);
  assert.match(reparsed.to, /carol@example\.com/);
  assert.equal(reparsed.threadHeaders.inReplyTo, "<m1@example.com>");
});

test("email service supports IMAP operations, any folder, live-edge polling, drafts, and threaded SMTP sends", async (ctx) => {
  const { core } = fixture(ctx);
  const fake = createFakeEmailBackend();
  core.email.backend = fake.backend;

  const toolsBefore = registry(core, "main", "r0", AbortSignal.timeout(10_000));
  assert.equal(toolsBefore.email_search, undefined);

  const status = await core.email.configure({
    enabled: true,
    username: "owner@example.com",
    imapHost: "imap.example.com",
    smtpHost: "smtp.example.com",
    password: "app-secret-password",
    folders: ["INBOX", "Archive"],
    drafts: "Drafts",
  });
  assert.equal(status.connected, true);
  assert.equal(status.passwordSource, "local");
  assert.equal(core.s.prefs()["email.password"], undefined);

  const tools = registry(core, "main", "r1", AbortSignal.timeout(10_000));
  const listed = await tools.email_list_folders.call({});
  assert.equal(listed.folders.length, 2);
  assert.equal(listed.allFolders.length, 4);

  const search = await tools.email_search.call({ folder: "INBOX" });
  assert.equal(search.messages.length, 1);
  assert.equal(search.messages[0].subject, "你好");
  assert.equal(search.messages[0].unread, true);
  const handle = search.messages[0].id;

  const full = await tools.email_read.call({ id: handle });
  assert.equal(full.body, "Hello from Alice.");
  assert.equal(full.unread, true);

  await tools.email_mark_read.call({ id: handle, read: true });
  assert.equal(fake.folders.get("INBOX")!.messages.get(101)!.seen, true);

  const draft = await tools.email_create_draft.call({
    replyTo: handle,
    body: "Got it, replying soon.",
  });
  assert.equal(draft.saved, true);
  assert.equal(draft.to, "alice@example.com");
  assert.equal(draft.subject, "Re: 你好");
  assert.equal(fake.folders.get("Drafts")!.messages.size, 1);

  // Move to a non-polled folder (Sent) also works cleanly.
  await tools.email_move_folder.call({ id: handle, destination: "Sent" });
  assert.equal(fake.folders.get("INBOX")!.messages.size, 0);
  assert.equal(fake.folders.get("Sent")!.messages.size, 1);
  const sentSearch = await tools.email_search.call({ folder: "Sent" });
  assert.equal(sentSearch.messages.length, 1);

  // Live-edge polling: first poll sets watermark without replaying history.
  const firstPoll = await core.email.pollOnce(1000);
  assert.equal(firstPoll.length, 0);

  // New mail arrives after watermark.
  const inbox = fake.folders.get("INBOX")!;
  inbox.messages.set(inbox.nextUid++, {
    seen: false,
    raw: Buffer.from(
      [
        "From: carol@example.com",
        "To: owner@example.com",
        "Subject: Breaking News",
        "Message-ID: <m102@example.com>",
        "",
        "Something new arrived.",
      ].join("\r\n"),
    ),
  });
  const secondPoll = await core.email.pollOnce(2000);
  assert.equal(secondPoll.length, 1);
  assert.equal(secondPoll[0].subject, "Breaking News");
  const queued = core.s.byStatus("delivery", "queued");
  assert.ok(queued.some((d) => d.event.kind === "email.message"));

  // Multi-recipient + threaded SMTP send succeeds via EmailService.
  const sendRes = await core.email.sendEmail({
    to: "Carol <carol@example.com>, bob@example.com",
    cc: "dave@example.com",
    subject: "Ack",
    body: "Received!",
  });
  assert.equal(sendRes.to, "Carol <carol@example.com>, bob@example.com");
  assert.equal(fake.sent.length, 1);
  assert.equal(fake.sent[0].from, "owner@example.com");
  assert.deepEqual(fake.sent[0].to, [
    "carol@example.com",
    "bob@example.com",
    "dave@example.com",
  ]);
});
