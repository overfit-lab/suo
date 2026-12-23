import { randomUUID } from "node:crypto";
import { parseHTML } from "linkedom";
import { ensure } from "../storage/index.ts";
const MAX_BODY_CHARS = 16_000;
const MAX_SNIPPET_CHARS = 320;
const MAX_HEADER_CHARS = 1024;
const MAX_MIME_DEPTH = 8;
const MAX_MIME_PARTS = 100;
const MAX_ATTACHMENTS = 20;
const BARE_EMAIL_RE =
  /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;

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
  const raw = charset.trim().toLowerCase().replace(/^"|"$/g, "") || "utf-8";
  const normalized =
    raw === "utf8"
      ? "utf-8"
      : raw === "gb2312" || raw === "gbk"
        ? "gbk"
        : raw === "us-ascii" || raw === "ascii"
          ? "utf-8"
          : raw;
  try {
    return new TextDecoder(normalized).decode(bytes);
  } catch {
    try {
      return new TextDecoder("utf-8").decode(bytes);
    } catch {
      return bytes.toString("latin1");
    }
  }
}

function qpBytes(input: string): Buffer {
  const cleaned = input.replace(/=\r?\n/g, "");
  const bytes: number[] = [];
  for (let i = 0; i < cleaned.length; i++) {
    const char = cleaned[i];
    if (
      char === "=" &&
      i + 2 < cleaned.length &&
      /^[0-9a-fA-F]{2}$/.test(cleaned.slice(i + 1, i + 3))
    ) {
      bytes.push(Number.parseInt(cleaned.slice(i + 1, i + 3), 16));
      i += 2;
      continue;
    }
    const code = cleaned.charCodeAt(i);
    if (code <= 0xff) bytes.push(code);
    else bytes.push(...Buffer.from(char, "utf8"));
  }
  return Buffer.from(bytes);
}

function decodeQuotedPrintable(input: string, charset = "utf-8") {
  return decodeCharset(qpBytes(input), charset);
}

function decodeRfc2047Word(charset: string, encoding: string, data: string) {
  const name = charset.trim().replace(/\*.*$/, "") || "utf-8";
  if (encoding.toUpperCase() === "B") {
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(data)) return undefined;
    const bytes = Buffer.from(data, "base64");
    return safeText(decodeCharset(bytes, name));
  }
  return safeText(
    decodeCharset(qpBytes(data.replace(/_/g, " ")), name),
  );
}

export function decodeRfc2047(value: string) {
  const word = /=\?([^\s?]+)\?([bBqQ])\?([^?]*)\?=/g;
  let out = "";
  let last = 0;
  let previousEncoded = false;
  let match: RegExpExecArray | null;
  while ((match = word.exec(value))) {
    const gap = value.slice(last, match.index);
    if (!(previousEncoded && /^\s*$/.test(gap))) out += gap;
    const decoded = decodeRfc2047Word(match[1], match[2], match[3]);
    out += decoded === undefined ? match[0] : decoded;
    last = match.index + match[0].length;
    previousEncoded = decoded !== undefined;
  }
  out += value.slice(last);
  return out;
}

function encodeRfc2047(value: string) {
  if (/^[\x20-\x7e]*$/.test(value)) return value;
  return `=?UTF-8?B?${Buffer.from(value, "utf8").toString("base64")}?=`;
}

function splitHeaderParams(input: string): string[] {
  const parts: string[] = [];
  let current = "";
  let quoted = false;
  let escaped = false;
  for (const char of input) {
    if (escaped) {
      current += char;
      escaped = false;
      continue;
    }
    if (quoted && char === "\\") {
      current += char;
      escaped = true;
      continue;
    }
    if (char === '"') {
      quoted = !quoted;
      current += char;
      continue;
    }
    if (char === ";" && !quoted) {
      parts.push(current);
      current = "";
      continue;
    }
    current += char;
  }
  parts.push(current);
  return parts;
}

function unquoteParam(value: string) {
  const trimmed = value.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"'))
    return trimmed.slice(1, -1).replace(/\\(.)/g, "$1");
  return trimmed;
}

function percentDecodeBytes(value: string): Buffer {
  const bytes: number[] = [];
  for (let i = 0; i < value.length; i++) {
    if (
      value[i] === "%" &&
      i + 2 < value.length &&
      /^[0-9a-fA-F]{2}$/.test(value.slice(i + 1, i + 3))
    ) {
      bytes.push(Number.parseInt(value.slice(i + 1, i + 3), 16));
      i += 2;
      continue;
    }
    const code = value.charCodeAt(i);
    if (code <= 0xff) bytes.push(code);
    else bytes.push(...Buffer.from(value[i], "utf8"));
  }
  return Buffer.from(bytes);
}

function decodeRfc2231Extended(value: string) {
  const match = /^([^']*)'([^']*)'(.*)$/.exec(value);
  const charset = match?.[1] || "utf-8";
  const encoded = match ? match[3] : value;
  return safeText(decodeCharset(percentDecodeBytes(encoded), charset));
}

function parseHeaderParams(value: string) {
  const segments = splitHeaderParams(value);
  const plain = new Map<string, string>();
  const extended = new Map<string, string>();
  const continuations = new Map<
    string,
    { index: number; encoded: boolean; value: string }[]
  >();
  for (const segment of segments.slice(1)) {
    const eq = segment.indexOf("=");
    if (eq <= 0) continue;
    const key = segment.slice(0, eq).trim().toLowerCase();
    const raw = unquoteParam(segment.slice(eq + 1));
    const cont = /^([^*]+)\*(\d+)(\*)?$/.exec(key);
    if (cont) {
      const list = continuations.get(cont[1]) ?? [];
      list.push({
        index: Number.parseInt(cont[2], 10),
        encoded: Boolean(cont[3]),
        value: raw,
      });
      continuations.set(cont[1], list);
      continue;
    }
    if (key.endsWith("*")) {
      extended.set(key.slice(0, -1), decodeRfc2231Extended(raw));
    } else if (!plain.has(key)) {
      plain.set(key, raw);
    }
  }
  for (const [name, list] of continuations) {
    list.sort((left, right) => left.index - right.index);
    const first = list[0];
    let charset = "utf-8";
    let firstValue = first?.value ?? "";
    if (first?.encoded) {
      const match = /^([^']*)'([^']*)'(.*)$/.exec(firstValue);
      if (match) {
        charset = match[1] || "utf-8";
        firstValue = match[3];
      }
    }
    const chunks: Buffer[] = [];
    list.forEach((entry, position) => {
      const value = position === 0 ? firstValue : entry.value;
      chunks.push(
        entry.encoded
          ? percentDecodeBytes(value)
          : Buffer.from(value, "utf8"),
      );
    });
    extended.set(name, safeText(decodeCharset(Buffer.concat(chunks), charset)));
  }
  for (const [name, value] of extended) plain.set(name, value);
  return { lead: segments[0].trim(), params: plain };
}

function parseHeaders(headerBlock: string) {
  const unfolded: string[] = [];
  for (const line of headerBlock.split(/\r\n|\n|\r/)) {
    if (/^[ \t]/.test(line)) {
      if (unfolded.length)
        unfolded[unfolded.length - 1] += " " + line.trim();
      continue;
    }
    if (line.trim()) unfolded.push(line);
  }
  const collected = new Map<string, string[]>();
  for (const line of unfolded) {
    const idx = line.indexOf(":");
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim().toLowerCase();
    if (!/^[!#$%&'*+\-.^_`|~0-9a-z]+$/.test(key)) continue;
    const value = safeText(decodeRfc2047(line.slice(idx + 1).trim()))
      .replace(/\s+/g, " ")
      .slice(0, MAX_HEADER_CHARS);
    const list = collected.get(key) ?? [];
    list.push(value);
    collected.set(key, list);
  }
  const headers = new Map<string, string>();
  for (const [key, values] of collected) {
    headers.set(
      key,
      key === "to" || key === "cc" || key === "bcc"
        ? values.join(", ")
        : values[0],
    );
  }
  return headers;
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
    const bytes = Buffer.from(
      raw.replace(/[^A-Za-z0-9+/=]/g, ""),
      "base64",
    );
    return { text: decodeCharset(bytes, charset), size: bytes.length };
  }
  if (enc === "quoted-printable") {
    const bytes = qpBytes(raw);
    return {
      text: decodeCharset(bytes, charset),
      size: bytes.length,
    };
  }
  const bytes = Buffer.from(raw, "latin1");
  return { text: decodeCharset(bytes, charset), size: bytes.length };
}

function splitHeaderBody(raw: string): [string, string] {
  const match = /\r\n\r\n|\n\n|\r\r/.exec(raw);
  if (!match) return [raw, ""];
  return [raw.slice(0, match.index), raw.slice(match.index + match[0].length)];
}

function splitMultipart(body: string, boundary: string) {
  const escaped = boundary.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const delimiter = new RegExp(
    `(?:^|\\r?\\n)--${escaped}(--)?[ \\t]*(?:\\r?\\n|$)`,
    "g",
  );
  const parts: string[] = [];
  let start: number | null = null;
  let match: RegExpExecArray | null;
  while ((match = delimiter.exec(body))) {
    if (start !== null) {
      const part = body.slice(start, match.index);
      if (part.length) parts.push(part);
    }
    if (match[1]) {
      start = null;
      break;
    }
    start = match.index + match[0].length;
  }
  if (start !== null) {
    const tail = body.slice(start);
    if (tail.length) parts.push(tail);
  }
  return parts;
}

interface ExtractState {
  parts: number;
  attachments: number;
}

function extractParts(
  raw: string,
  out: {
    plain?: string;
    html?: string;
    attachments: ParsedEmailAttachment[];
  },
  state: ExtractState,
  depth = 0,
) {
  if (depth > MAX_MIME_DEPTH || state.parts >= MAX_MIME_PARTS) return;
  state.parts++;
  const [headerText, bodyText] = splitHeaderBody(raw);
  const headers = parseHeaders(headerText);
  const contentType = headers.get("content-type") || "text/plain; charset=utf-8";
  const parsedType = parseHeaderParams(contentType);
  const mime = parsedType.lead.toLowerCase() || "text/plain";
  const charset = parsedType.params.get("charset") || "utf-8";
  const dispositionHeader = headers.get("content-disposition") || "";
  const disposition = parseHeaderParams(dispositionHeader);
  const encoding = headers.get("content-transfer-encoding") || "";

  if (mime.startsWith("multipart/")) {
    const boundary = parsedType.params.get("boundary");
    if (!boundary) return;
    for (const part of splitMultipart(bodyText, boundary)) {
      if (state.parts >= MAX_MIME_PARTS) break;
      extractParts(part, out, state, depth + 1);
    }
    return;
  }

  const filename =
    disposition.params.get("filename") ||
    parsedType.params.get("name") ||
    "";
  const isAttachment =
    disposition.lead.toLowerCase().startsWith("attachment") ||
    Boolean(filename);
  const decoded = decodeBody(bodyText, encoding, charset);

  if (isAttachment) {
    if (state.attachments >= MAX_ATTACHMENTS) return;
    state.attachments++;
    out.attachments.push({
      name: safeText(decodeRfc2047(filename || "attachment")),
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
    extractParts(text, extracted, { parts: 0, attachments: 0 });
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
