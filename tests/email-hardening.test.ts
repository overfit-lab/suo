import { test } from "node:test";
import assert from "node:assert/strict";
import { fixture } from "./fixture.ts";
import {
  composeEmailMessage,
  parseAddressList,
  parseEmailMessage,
} from "../packages/email/codec.ts";

test("MIME parser handles inline boundary text, adjacent encoded words, RFC2231 names and attachment caps", async () => {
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
  const parsed = await parseEmailMessage(raw);
  assert.equal(parsed.subject, "Hello World");
  assert.match(parsed.to, /first@example\.com/);
  assert.match(parsed.to, /second@example\.com/);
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
  assert.equal((await parseEmailMessage(Buffer.from(many))).attachments.length, 20);
});

test("address validation rejects CRLF injection and accepts multi-recipient display names", async () => {
  assert.deepEqual(
    parseAddressList('"Alice, Dev" <alice@example.com>, bob@example.com'),
    ['"Alice, Dev" <alice@example.com>', "bob@example.com"],
  );
  assert.throws(() => parseAddressList("alice@example.com\r\nBcc: evil@example.com"));
  assert.throws(() => parseAddressList("not-an-email"));
  await assert.rejects(() =>
    composeEmailMessage({
      from: "owner@example.com",
      to: "bad@host",
      body: "hi",
    }),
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
