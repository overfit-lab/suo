import { test } from "node:test";
import assert from "node:assert/strict";
import { Duplex } from "node:stream";
import { fixture } from "./fixture.ts";
import { registry } from "../packages/tools/index.ts";
import { composeMessage, parseMessage } from "../packages/email/mime.ts";
import { decodeImapFolder, encodeImapFolder } from "../packages/email/imap.ts";

class MockDuplex extends Duplex {
  onClientData: (chunk: Buffer) => void;
  constructor(onClientData: (chunk: Buffer) => void) {
    super();
    this.onClientData = onClientData;
  }
  _read() {}
  _write(chunk: Buffer, _enc: BufferEncoding, cb: (err?: Error | null) => void) {
    this.onClientData(chunk);
    cb();
  }
  send(data: string | Buffer) {
    this.push(typeof data === "string" ? Buffer.from(data, "latin1") : data);
  }
}

function createFakeImapState() {
  const folders = new Map<
    string,
    {
      uidValidity: number;
      nextUid: number;
      messages: Map<number, { flags: Set<string>; raw: Buffer }>;
    }
  >();
  folders.set("INBOX", {
    uidValidity: 42,
    nextUid: 102,
    messages: new Map([
      [
        101,
        {
          flags: new Set<string>(),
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
  folders.set("Drafts", { uidValidity: 9, nextUid: 1, messages: new Map() });

  const transport = async () => {
    let buf = Buffer.alloc(0);
    let selected = "INBOX";
    let pendingLiteral: { tag: string; cmd: string; size: number } | null = null;

    const socket = new MockDuplex((chunk) => {
      buf = Buffer.concat([buf, chunk]);
      processBuffer();
    });

    const processBuffer = () => {
      while (true) {
        if (pendingLiteral) {
          if (buf.length < pendingLiteral.size + 2) return;
          const literal = buf.subarray(0, pendingLiteral.size);
          buf = buf.subarray(pendingLiteral.size + 2);
          const { tag, cmd } = pendingLiteral;
          pendingLiteral = null;
          if (/^APPEND\b/i.test(cmd)) {
            const box = folders.get("Drafts")!;
            box.messages.set(box.nextUid++, {
              flags: new Set(["\\Draft", "\\Seen"]),
              raw: Buffer.from(literal),
            });
            socket.send(`${tag} OK APPEND completed\r\n`);
          } else {
            const box = folders.get(selected)!;
            const uids = [...box.messages.keys()].join(" ");
            socket.send(`* SEARCH ${uids}\r\n${tag} OK SEARCH completed\r\n`);
          }
          continue;
        }
        const idx = buf.indexOf("\r\n");
        if (idx === -1) return;
        const line = buf.subarray(0, idx).toString("latin1");
        buf = buf.subarray(idx + 2);
        const space = line.indexOf(" ");
        const tag = line.slice(0, space);
        const cmd = line.slice(space + 1);

        const litMatch = /\{(\d+)\}$/.exec(cmd);
        if (litMatch) {
          pendingLiteral = {
            tag,
            cmd,
            size: Number.parseInt(litMatch[1], 10),
          };
          socket.send("+ Ready for literal\r\n");
          continue;
        }

        if (/^LOGIN\b/i.test(cmd)) {
          socket.send(`${tag} OK LOGIN completed\r\n`);
        } else if (/^CAPABILITY\b/i.test(cmd)) {
          socket.send(`* CAPABILITY IMAP4rev1 UIDPLUS MOVE ID\r\n${tag} OK\r\n`);
        } else if (/^ID\b/i.test(cmd)) {
          socket.send(`* ID NIL\r\n${tag} OK\r\n`);
        } else if (/^LIST\b/i.test(cmd)) {
          socket.send('* LIST (\\HasNoChildren) "/" "INBOX"\r\n');
          socket.send('* LIST (\\HasNoChildren \\Archive) "/" "Archive"\r\n');
          socket.send('* LIST (\\HasNoChildren \\Drafts) "/" "Drafts"\r\n');
          socket.send(`${tag} OK LIST completed\r\n`);
        } else if (/^(EXAMINE|SELECT)\s+"([^"]+)"/i.test(cmd)) {
          selected = /^(EXAMINE|SELECT)\s+"([^"]+)"/i.exec(cmd)![2];
          const box = folders.get(selected);
          if (!box) {
            socket.send(`${tag} NO No such folder\r\n`);
            continue;
          }
          socket.send(`* OK [UIDVALIDITY ${box.uidValidity}] UIDs valid\r\n`);
          socket.send(`* OK [UIDNEXT ${box.nextUid}] Predicted next UID\r\n`);
          socket.send(`${tag} OK SELECT completed\r\n`);
        } else if (/^UID SEARCH\b/i.test(cmd)) {
          const box = folders.get(selected)!;
          const uids = [...box.messages.keys()].sort((a, b) => a - b);
          socket.send(`* SEARCH ${uids.join(" ")}\r\n${tag} OK SEARCH completed\r\n`);
        } else if (/^UID FETCH\s+([\d,]+)/i.test(cmd)) {
          const box = folders.get(selected)!;
          const reqUids = /^UID FETCH\s+([\d,]+)/i
            .exec(cmd)![1]
            .split(",")
            .map((n) => Number.parseInt(n, 10));
          for (const uid of reqUids) {
            const msg = box.messages.get(uid);
            if (!msg) continue;
            const flags = [...msg.flags].join(" ");
            socket.send(
              `* 1 FETCH (UID ${uid} FLAGS (${flags}) BODY[]<0> {${msg.raw.length}}\r\n`,
            );
            socket.send(msg.raw);
            socket.send(")\r\n");
          }
          socket.send(`${tag} OK FETCH completed\r\n`);
        } else if (/^UID STORE\s+(\d+)\s+([+-])FLAGS\s+\(([^)]+)\)/i.test(cmd)) {
          const [, u, sign, flag] =
            /^UID STORE\s+(\d+)\s+([+-])FLAGS\s+\(([^)]+)\)/i.exec(cmd)!;
          const msg = folders.get(selected)!.messages.get(Number.parseInt(u, 10));
          if (msg) {
            if (sign === "+") msg.flags.add(flag);
            else msg.flags.delete(flag);
          }
          socket.send(`${tag} OK STORE completed\r\n`);
        } else if (/^UID MOVE\s+(\d+)\s+"([^"]+)"/i.test(cmd)) {
          const [, u, dest] = /^UID MOVE\s+(\d+)\s+"([^"]+)"/i.exec(cmd)!;
          const uid = Number.parseInt(u, 10);
          const srcBox = folders.get(selected)!;
          const dstBox = folders.get(dest)!;
          const msg = srcBox.messages.get(uid);
          if (msg) {
            srcBox.messages.delete(uid);
            dstBox.messages.set(dstBox.nextUid++, msg);
          }
          socket.send(`${tag} OK MOVE completed\r\n`);
        } else if (/^LOGOUT\b/i.test(cmd)) {
          socket.send(`* BYE\r\n${tag} OK LOGOUT\r\n`);
          socket.end();
        } else {
          socket.send(`${tag} BAD Unknown command\r\n`);
        }
      }
    };

    queueMicrotask(() => socket.send("* OK IMAP ready\r\n"));
    return socket;
  };

  return { folders, transport };
}

function createFakeSmtp() {
  const sent: { from: string; to: string[]; data: string }[] = [];
  const transport = async () => {
    let buf = "";
    let inData = false;
    let current = { from: "", to: [] as string[], data: "" };
    const socket = new MockDuplex((chunk) => {
      buf += chunk.toString("latin1");
      while (true) {
        if (inData) {
          const endIdx = buf.indexOf("\r\n.\r\n");
          if (endIdx === -1) return;
          current.data = buf.slice(0, endIdx);
          buf = buf.slice(endIdx + 5);
          inData = false;
          sent.push({ ...current, to: [...current.to] });
          socket.send("250 OK queued\r\n");
          continue;
        }
        const idx = buf.indexOf("\r\n");
        if (idx === -1) return;
        const line = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        if (/^EHLO\b/i.test(line)) {
          socket.send("250-mock.smtp\r\n250 AUTH PLAIN LOGIN\r\n");
        } else if (/^AUTH PLAIN\b/i.test(line)) {
          socket.send("235 Authentication succeeded\r\n");
        } else if (/^MAIL FROM:<([^>]+)>/i.test(line)) {
          current = { from: /^MAIL FROM:<([^>]+)>/i.exec(line)![1], to: [], data: "" };
          socket.send("250 OK\r\n");
        } else if (/^RCPT TO:<([^>]+)>/i.test(line)) {
          current.to.push(/^RCPT TO:<([^>]+)>/i.exec(line)![1]);
          socket.send("250 OK\r\n");
        } else if (/^DATA$/i.test(line)) {
          inData = true;
          socket.send("354 Start mail input\r\n");
        } else if (/^QUIT$/i.test(line)) {
          socket.send("221 Bye\r\n");
          socket.end();
        } else {
          socket.send("500 Unknown\r\n");
        }
      }
    });
    queueMicrotask(() => socket.send("220 mock.smtp ESMTP\r\n"));
    return socket;
  };
  return { sent, transport };
}

test("MIME parser/composer and modified UTF-7 folder encoding handle Unicode and multipart mail", () => {
  assert.equal(decodeImapFolder(encodeImapFolder("收件箱")), "收件箱");
  assert.equal(decodeImapFolder(encodeImapFolder("A&B")), "A&B");

  const multipart = Buffer.from(
    [
      "From: Bob <bob@example.com>",
      "To: owner@example.com",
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
  const parsed = parseMessage(multipart);
  assert.equal(parsed.subject, "测试邮件");
  assert.equal(parsed.body, "Hello HTML");
  assert.equal(parsed.attachments.length, 1);
  assert.equal(parsed.attachments[0].name, "report.pdf");

  const composed = composeMessage({
    from: "owner@example.com",
    to: "bob@example.com",
    subject: "Re: 测试",
    body: "收到，谢谢！",
  });
  const reparsed = parseMessage(composed.raw);
  assert.equal(reparsed.subject, "Re: 测试");
  assert.equal(reparsed.body, "收到，谢谢！");
});

test("email service supports IMAP operations, live-edge polling, drafts, and SMTP sends", async (ctx) => {
  const { core } = fixture(ctx);
  const imap = createFakeImapState();
  const smtp = createFakeSmtp();
  core.email.imapTransport = imap.transport;
  core.email.smtpTransport = smtp.transport;

  // Before enabling, email tools are not exposed.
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
    wake: "all",
  });
  assert.equal(status.connected, true);
  assert.equal(status.passwordSource, "local");
  // Password lives only in credentials, never in SQLite preferences.
  assert.equal(core.s.prefs()["email.password"], undefined);

  const tools = registry(core, "main", "r1", AbortSignal.timeout(10_000));
  const listed = await tools.email_list_folders.call({});
  assert.equal(listed.folders.length, 2);
  assert.equal(listed.allFolders.length, 3);

  const search = await tools.email_search.call({ folder: "INBOX" });
  assert.equal(search.messages.length, 1);
  assert.equal(search.messages[0].subject, "你好");
  assert.equal(search.messages[0].unread, true);
  const handle = search.messages[0].id;

  const full = await tools.email_read.call({ id: handle });
  assert.equal(full.body, "Hello from Alice.");
  assert.equal(full.unread, true);

  await tools.email_mark_read.call({ id: handle, read: true });
  assert.equal(imap.folders.get("INBOX")!.messages.get(101)!.flags.has("\\Seen"), true);

  const draft = await tools.email_create_draft.call({
    replyTo: handle,
    body: "Got it, replying soon.",
  });
  assert.equal(draft.saved, true);
  assert.equal(draft.to, "alice@example.com");
  assert.equal(draft.subject, "Re: 你好");
  assert.equal(imap.folders.get("Drafts")!.messages.size, 1);

  await tools.email_move_folder.call({ id: handle, destination: "Archive" });
  assert.equal(imap.folders.get("INBOX")!.messages.size, 0);
  assert.equal(imap.folders.get("Archive")!.messages.size, 1);

  // Live-edge polling: first poll sets watermark without replaying history.
  const firstPoll = await core.email.pollOnce(1000);
  assert.equal(firstPoll.length, 0);

  // New mail arrives after watermark.
  const inbox = imap.folders.get("INBOX")!;
  inbox.messages.set(inbox.nextUid++, {
    flags: new Set<string>(),
    raw: Buffer.from(
      [
        "From: carol@example.com",
        "To: owner@example.com",
        "Subject: Breaking News",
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

  // SMTP send succeeds via EmailService.
  const sendRes = await core.email.sendEmail({
    to: "carol@example.com",
    subject: "Ack",
    body: "Received!",
  });
  assert.equal(sendRes.to, "carol@example.com");
  assert.equal(smtp.sent.length, 1);
  assert.equal(smtp.sent[0].from, "owner@example.com");
  assert.deepEqual(smtp.sent[0].to, ["carol@example.com"]);
});
