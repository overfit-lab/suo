import { test } from "node:test";
import assert from "node:assert/strict";
import { Duplex } from "node:stream";
import { fixture } from "./fixture.ts";
import { parseMessage } from "../packages/email/mime.ts";
import { ImapClient } from "../packages/email/imap.ts";
import { sendSmtpMail } from "../packages/email/smtp.ts";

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

test("MIME parser handles inline boundary text, adjacent encoded words, RFC2231 names and limits", () => {
  const raw = Buffer.from(
    [
      "From: bob@example.com",
      "To: first@example.com",
      "To: second@example.com",
      "Subject: =?UTF-8?Q?Hello?= =?UTF-8?Q?_World?=",
      'Content-Type: multipart/mixed; boundary="b1"',
      "",
      "preamble",
      "--b1",
      'Content-Type: text/plain; charset="utf-8"',
      "",
      "quoted --b1 inline text",
      "--b1",
      "Content-Type: application/pdf",
      "Content-Disposition: attachment; filename*0*=utf-8''%E6%8A%A5%E5%91%8A; filename*1*=%20final.pdf",
      "Content-Transfer-Encoding: base64",
      "",
      Buffer.from("PDF").toString("base64"),
      "--b1--",
    ].join("\r\n"),
  );
  const parsed = parseMessage(raw);
  assert.equal(parsed.subject, "Hello World");
  assert.equal(parsed.to, "first@example.com, second@example.com");
  assert.equal(parsed.body, "quoted --b1 inline text");
  assert.equal(parsed.attachments.length, 1);
  assert.equal(parsed.attachments[0].name, "报告 final.pdf");

  const many = [
    'Content-Type: multipart/mixed; boundary="x"',
    "",
    ...Array.from({ length: 25 }, (_, index) =>
      [
        "--x",
        "Content-Type: application/octet-stream",
        `Content-Disposition: attachment; filename="file-${index}.bin"`,
        "Content-Transfer-Encoding: base64",
        "",
        Buffer.from("data").toString("base64"),
      ].join("\r\n"),
    ),
    "--x--",
  ].join("\r\n");
  assert.equal(parseMessage(Buffer.from(many)).attachments.length, 20);
  assert.equal(
    parseMessage(
      Buffer.from(
        'Content-Type: multipart/mixed; boundary="x"\r\n\r\n--x\r\nContent-Type: text/plain\r\n\r\nhi',
      ),
    ).body,
    "hi",
  );
});

test("email config binds passwords to account identity and resolves inferred hosts and TLS options", async (ctx) => {
  const { core } = fixture(ctx);
  const initial = await core.email.configure({
    enabled: false,
    username: "alice@gmail.com",
    password: "secret-1",
  });
  assert.equal(initial.imapHost, "imap.gmail.com");
  assert.equal(initial.smtpHost, "smtp.gmail.com");
  assert.equal(initial.passwordSource, "local");
  assert.equal(initial.imapTls, "implicit");
  assert.equal(initial.imapPort, 993);
  assert.equal(initial.smtpPort, 465);

  core.s.patch("preferences", {
    values: {
      ...core.s.prefs(),
      "email.imapHost": "imap.gmail.com",
      "email.smtpHost": "smtp.gmail.com",
    },
  });
  const changed = await core.email.configure({
    enabled: false,
    username: "bob@qq.com",
  });
  assert.equal(changed.imapHost, "imap.qq.com");
  assert.equal(changed.smtpHost, "smtp.qq.com");
  assert.equal(changed.passwordSource, "none");
  assert.equal(changed.configured, false);

  const explicit = await core.email.configure({
    enabled: false,
    username: "alice@gmail.com",
    password: "secret-2",
    imapTls: "starttls",
    imapPort: 1993,
    smtpTls: "starttls",
  });
  assert.equal(explicit.imapTls, "starttls");
  assert.equal(explicit.imapPort, 1993);
  assert.equal(explicit.smtpTls, "starttls");
  assert.equal(explicit.smtpPort, 587);
  assert.equal(explicit.passwordSource, "local");

  const moved = await core.email.configure({
    enabled: false,
    imapHost: "imap.other.example",
  });
  assert.equal(moved.passwordSource, "none");
});


test("IMAP negotiates advertised AUTH PLAIN and falls back to COPY, STORE and EXPUNGE without MOVE", async () => {
  const commands: string[] = [];
  let startTls = false;
  const transport = async () => {
    let buffer = "";
    const socket = new MockDuplex((chunk) => {
      buffer += chunk.toString("latin1");
      while (true) {
        const idx = buffer.indexOf("\r\n");
        if (idx === -1) return;
        const line = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        commands.push(line);
        const space = line.indexOf(" ");
        const tag = line.slice(0, space);
        const cmd = line.slice(space + 1);
        if (/^CAPABILITY/i.test(cmd))
          socket.send(
            `* CAPABILITY IMAP4rev1 UIDPLUS SASL-IR AUTH=PLAIN${startTls ? "" : " STARTTLS"}\r\n${tag} OK\r\n`,
          );
        else if (/^STARTTLS/i.test(cmd)) {
          startTls = true;
          socket.send(`${tag} OK begin TLS\r\n`);
        } else if (/^LOGOUT/i.test(cmd))
          socket.send(`* BYE\r\n${tag} OK\r\n`);
        else socket.send(`${tag} OK\r\n`);
      }
    });
    queueMicrotask(() => socket.send("* OK ready\r\n"));
    return socket;
  };
  const client = await ImapClient.connect("imap.example.com", {
    tls: "starttls",
    transport,
  });
  await client.login("user", "pass");
  await client.uidMove(5, "Archive");
  await client.logout();
  assert.ok(commands.some((line) => / STARTTLS$/.test(line)));
  const plain = commands.find((line) => / AUTHENTICATE PLAIN /.test(line));
  assert.ok(plain);
  assert.ok(
    plain.endsWith(
      Buffer.from("\0user\0pass", "utf8").toString("base64"),
    ),
  );
  assert.ok(commands.some((line) => / UID COPY 5 "Archive"$/.test(line)));
  assert.ok(commands.some((line) => / UID STORE 5 \+FLAGS \(\\Deleted\)$/.test(line)));
  assert.ok(commands.some((line) => / UID EXPUNGE 5$/.test(line)));
  assert.equal(commands.some((line) => / UID MOVE /.test(line)), false);
});

test("SMTP upgrades with STARTTLS and selects advertised AUTH LOGIN only", async () => {
  const commands: string[] = [];
  let tls = false;
  let authStep = 0;
  let inData = false;
  const transport = async () => {
    let buffer = "";
    const socket = new MockDuplex((chunk) => {
      buffer += chunk.toString("latin1");
      while (true) {
        const idx = buffer.indexOf("\r\n");
        if (idx === -1) return;
        const line = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        if (inData) {
          if (line === ".") {
            inData = false;
            socket.send("250 queued\r\n");
          }
          continue;
        }
        commands.push(line);
        if (/^EHLO/i.test(line))
          socket.send(
            tls
              ? "250-mock.smtp\r\n250 AUTH LOGIN\r\n"
              : "250-mock.smtp\r\n250-STARTTLS\r\n250 OK\r\n",
          );
        else if (/^STARTTLS/i.test(line)) {
          tls = true;
          socket.send("220 ready\r\n");
        } else if (/^AUTH LOGIN/i.test(line)) {
          authStep = 1;
          socket.send("334 VXNlcm5hbWU6\r\n");
        } else if (authStep === 1) {
          authStep = 2;
          assert.equal(line, Buffer.from("user", "utf8").toString("base64"));
          socket.send("334 UGFzc3dvcmQ6\r\n");
        } else if (authStep === 2) {
          authStep = 3;
          assert.equal(line, Buffer.from("pass", "utf8").toString("base64"));
          socket.send("235 OK\r\n");
        } else if (/^DATA$/i.test(line)) {
          inData = true;
          socket.send("354 go\r\n");
        } else if (/^QUIT$/i.test(line)) socket.send("221 bye\r\n");
        else socket.send("250 OK\r\n");
      }
    });
    queueMicrotask(() => socket.send("220 mock ESMTP\r\n"));
    return socket;
  };
  await sendSmtpMail({
    host: "smtp.example.com",
    tls: "starttls",
    username: "user",
    password: "pass",
    from: "owner@example.com",
    to: ["bob@example.com"],
    raw: Buffer.from("Subject: Hi\r\n\r\nBody\r\n"),
    transport,
  });
  assert.equal(authStep, 3);
  assert.equal(
    commands.filter((line) => /^EHLO/i.test(line)).length,
    2,
  );
  assert.ok(commands.some((line) => /^AUTH LOGIN$/i.test(line)));
  assert.equal(commands.some((line) => /^AUTH PLAIN/i.test(line)), false);

  const noAuth = async () => {
    const socket = new MockDuplex((chunk) => {
      for (const line of chunk.toString("latin1").split("\r\n")) {
        if (/^EHLO/i.test(line)) socket.send("250 mock\r\n");
        else if (/^QUIT/i.test(line)) socket.send("221 bye\r\n");
      }
    });
    queueMicrotask(() => socket.send("220 mock ESMTP\r\n"));
    return socket;
  };
  await assert.rejects(
    () =>
      sendSmtpMail({
        host: "smtp.example.com",
        username: "user",
        password: "pass",
        from: "owner@example.com",
        to: ["bob@example.com"],
        raw: Buffer.from("Subject: Hi\r\n\r\nBody\r\n"),
        transport: noAuth,
      }),
    /does not advertise AUTH/,
  );
});
