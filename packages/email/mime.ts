import { randomUUID } from "node:crypto";
import { parseHTML } from "linkedom";
import { ensure } from "../storage/index.ts";

const MAX_BODY_CHARS = 16_000;
const MAX_SNIPPET_CHARS = 320;
const MAX_HEADER_CHARS = 1024;
const BARE_EMAIL_RE = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;

export interface ParsedEmailAttachment {
  name: string;
  type: string;
  size: number;
}

export interface ParsedEmail {
  messageId: string;
  from: string;
  to: string;
  cc: string;
  subject: string;
  date: string;
  threadHeaders: {
    inReplyTo: string;
    references: string;
  };
  snippet: string;
  body: string;
  attachments: ParsedEmailAttachment[];
}

function safeText(text: string) {
  return text.replace(/[\ud800-\udfff]/g, "\ufffd");
}

function decodeCharset(bytes: Buffer, charset = "utf-8") {
  try {
    return new TextDecoder(charset.trim().toLowerCase() || "utf-8").decode(bytes);
  } catch {
    return bytes.toString("utf8");
  }
}

function decodeQuotedPrintable(input: string, charset = "utf-8") {
  const cleaned = input.replace(/=\r?\n/g, "");
  const bytes: number[] = [];
  for (let i = 0; i < cleaned.length; i++) {
    if (
      cleaned[i] === "=" &&
      i + 2 < cleaned.length &&
      /^[0-9a-fA-F]{2}$/.test(cleaned.slice(i + 1, i + 3))
    ) {
      bytes.push(Number.parseInt(cleaned.slice(i + 1, i + 3), 16));
      i += 2;
    } else {
      bytes.push(cleaned.charCodeAt(i) & 0xff);
    }
  }
  return decodeCharset(Buffer.from(bytes), charset);
}

export function decodeRfc2047(value: string) {
  const collapsed = value.replace(/\?=\s+=\?/g, "?==?");
  return collapsed.replace(
    /=\?([^?]+)\?([bBqQ])\?([^?]*)\?=/g,
    (_, charset: string, enc: string, data: string) => {
      try {
        if (enc.toUpperCase() === "B") {
          return decodeCharset(Buffer.from(data, "base64"), charset);
        }
        return decodeQuotedPrintable(data.replace(/_/g, " "), charset);
      } catch {
        return data;
      }
    },
  );
}

function encodeRfc2047(value: string) {
  if (/^[\x20-\x7e]*$/.test(value)) return value;
  return `=?UTF-8?B?${Buffer.from(value, "utf8").toString("base64")}?=`;
}

function parseHeaders(headerBlock: string) {
  const unfolded = headerBlock.replace(/\r?\n[ \t]+/g, " ");
  const headers = new Map<string, string>();
  for (const line of unfolded.split(/\r?\n/)) {
    const idx = line.indexOf(":");
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim().toLowerCase();
    const val = safeText(decodeRfc2047(line.slice(idx + 1).trim()))
      .replace(/\s+/g, " ")
      .slice(0, MAX_HEADER_CHARS);
    if (!headers.has(key)) headers.set(key, val);
  }
  return headers;
}

function paramOf(headerValue: string, name: string) {
  const re = new RegExp(
    `(?:^|;)\\s*${name}\\s*=\\s*(?:"([^"]*)"|([^;\\s]*))`,
    "i",
  );
  const match = re.exec(headerValue);
  return (match?.[1] ?? match?.[2] ?? "").trim();
}

function htmlToText(markup: string) {
  const { document } = parseHTML(markup);
  for (const el of document.querySelectorAll("head,script,style,title,noscript"))
    el.remove();
  for (const el of document.querySelectorAll(
    "br,p,div,tr,li,h1,h2,h3,h4,h5,h6,table,blockquote,hr",
  ))
    el.append("\n");
  return (document.documentElement?.textContent ?? "")
    .replace(/[ \t\r\f\v\xa0]+/g, " ")
    .split("\n")
    .map((line) => line.trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function decodeBody(raw: string, encoding: string, charset: string) {
  const enc = encoding.trim().toLowerCase();
  if (enc === "base64") {
    const buf = Buffer.from(raw.replace(/\s+/g, ""), "base64");
    return { text: decodeCharset(buf, charset), size: buf.length };
  }
  if (enc === "quoted-printable") {
    const text = decodeQuotedPrintable(raw, charset);
    return { text, size: Buffer.byteLength(text, "utf8") };
  }
  const buf = Buffer.from(raw, "latin1");
  return { text: decodeCharset(buf, charset), size: buf.length };
}

function splitHeaderBody(raw: string): [string, string] {
  const match = /\r?\n\r?\n/.exec(raw);
  if (!match) return [raw, ""];
  return [raw.slice(0, match.index), raw.slice(match.index + match[0].length)];
}

function extractParts(
  raw: string,
  out: { plain?: string; html?: string; attachments: ParsedEmailAttachment[] },
  depth = 0,
) {
  if (depth > 8) return;
  const [headerText, bodyText] = splitHeaderBody(raw);
  const headers = parseHeaders(headerText);
  const contentType = headers.get("content-type") || "text/plain; charset=utf-8";
  const mime = contentType.split(";")[0].trim().toLowerCase();
  const charset = paramOf(contentType, "charset") || "utf-8";
  const disposition = headers.get("content-disposition") || "";
  const encoding = headers.get("content-transfer-encoding") || "";

  if (mime.startsWith("multipart/")) {
    const boundary = paramOf(contentType, "boundary");
    if (!boundary) return;
    const marker = `--${boundary}`;
    const segments = bodyText.split(marker).slice(1);
    for (const seg of segments) {
      if (seg.startsWith("--")) break;
      const trimmed = seg.replace(/^\r?\n/, "").replace(/\r?\n$/, "");
      if (trimmed) extractParts(trimmed, out, depth + 1);
    }
    return;
  }

  const filename =
    paramOf(disposition, "filename") || paramOf(contentType, "name");
  const isAttachment =
    disposition.toLowerCase().startsWith("attachment") || Boolean(filename);
  const decoded = decodeBody(bodyText, encoding, charset);

  if (isAttachment) {
    out.attachments.push({
      name: decodeRfc2047(filename || "attachment"),
      type: mime,
      size: decoded.size,
    });
    return;
  }
  if (mime === "text/plain" && out.plain === undefined) out.plain = decoded.text;
  else if (mime === "text/html" && out.html === undefined)
    out.html = decoded.text;
}

export function parseMessage(raw: Buffer): ParsedEmail {
  const text = raw.toString("latin1");
  const [headerText] = splitHeaderBody(text);
  const headers = parseHeaders(headerText);
  const extracted: {
    plain?: string;
    html?: string;
    attachments: ParsedEmailAttachment[];
  } = { attachments: [] };
  try {
    extractParts(text, extracted);
  } catch {
    // Broken MIME fragments must not stall polling.
  }
  const rawBody =
    extracted.plain !== undefined
      ? extracted.plain
      : extracted.html !== undefined
        ? htmlToText(extracted.html)
        : "";
  const body = safeText(rawBody.trim()).slice(0, MAX_BODY_CHARS);
  const snippet = body.replace(/\s+/g, " ").trim().slice(0, MAX_SNIPPET_CHARS);
  return {
    messageId: headers.get("message-id") ?? "",
    from: headers.get("from") ?? "",
    to: headers.get("to") ?? "",
    cc: headers.get("cc") ?? "",
    subject: headers.get("subject") ?? "",
    date: headers.get("date") ?? "",
    threadHeaders: {
      inReplyTo: headers.get("in-reply-to") ?? "",
      references: headers.get("references") ?? "",
    },
    snippet,
    body,
    attachments: extracted.attachments,
  };
}

export function validateEmailAddress(value: string) {
  const clean = value.trim();
  ensure(
    clean.length > 0 &&
      clean.length <= 254 &&
      /^[\x20-\x7e]+$/.test(clean) &&
      BARE_EMAIL_RE.test(clean),
    "Expected one bare ASCII email address",
  );
  return clean;
}

export function composeMessage(input: {
  from: string;
  to: string;
  cc?: string;
  subject: string;
  body: string;
  inReplyTo?: string;
  references?: string;
}) {
  const from = validateEmailAddress(input.from);
  const to = validateEmailAddress(input.to);
  const cc = input.cc?.trim() ? validateEmailAddress(input.cc) : "";
  const subject = input.subject ?? "";
  ensure(
    !/[\r\n\x00]/.test(subject) && subject.length <= 500,
    "Subject must be a single line of plain text",
  );
  const domain = from.split("@")[1] || "localhost";
  const messageId = `<${randomUUID()}@${domain}>`;
  const lines = [
    `From: ${from}`,
    `To: ${to}`,
    ...(cc ? [`Cc: ${cc}`] : []),
    `Subject: ${encodeRfc2047(subject)}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: ${messageId}`,
    ...(input.inReplyTo ? [`In-Reply-To: ${input.inReplyTo}`] : []),
    ...(input.references ? [`References: ${input.references}`] : []),
    "MIME-Version: 1.0",
    'Content-Type: text/plain; charset="utf-8"',
    "Content-Transfer-Encoding: base64",
    "",
  ];
  const encodedBody = Buffer.from(input.body, "utf8")
    .toString("base64")
    .replace(/.{1,76}/g, "$&\r\n");
  return {
    messageId,
    raw: Buffer.from(lines.join("\r\n") + "\r\n" + encodedBody, "ascii"),
  };
}
