import { randomUUID } from "node:crypto";
import { simpleParser, type AddressObject } from "mailparser";
import MailComposer from "nodemailer/lib/mail-composer/index.js";
import { ensure } from "../storage/index.ts";
import { stripHtml } from "../feeds/parse.ts";

const MAX_ATTACHMENTS = 20;
const SINGLE_ADDR_RE =
  /^[^\s<>@,;"\\()[\]:]+@[^\s<>@,;"\\()[\]:]+\.[^\s<>@,;"\\()[\]:]+$/;

export interface ParsedAttachment {
  name: string;
  contentType: string;
  size: number;
}

export interface ParsedEmail {
  from: string;
  to: string;
  cc: string;
  subject: string;
  date: string;
  messageId: string;
  threadHeaders: {
    inReplyTo?: string;
    references?: string;
  };
  body: string;
  snippet: string;
  attachments: ParsedAttachment[];
}

export interface ComposeEmailInput {
  from: string;
  to: string;
  cc?: string;
  subject?: string;
  body: string;
  inReplyTo?: string;
  references?: string;
}

function extractAddress(raw: string): string {
  const trimmed = raw.trim();
  const angle = /<([^<>]+)>/.exec(trimmed);
  return (angle ? angle[1] : trimmed).trim();
}

export function validateEmailAddress(raw: string): string {
  const value = raw.trim();
  ensure(value && !/[\r\n\x00]/.test(value), "Enter a valid email address", 400);
  const addr = extractAddress(value);
  ensure(
    addr.length <= 254 && SINGLE_ADDR_RE.test(addr),
    `Invalid email address: ${value}`,
    400,
  );
  return value;
}

export function parseAddressList(raw: string): string[] {
  ensure(
    raw.trim() && !/[\r\n\x00]/.test(raw),
    "Enter a valid email address",
    400,
  );
  // Split on commas outside double quotes.
  const parts: string[] = [];
  let current = "";
  let quoted = false;
  for (const ch of raw) {
    if (ch === '"') quoted = !quoted;
    if (ch === "," && !quoted) {
      if (current.trim()) parts.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  if (current.trim()) parts.push(current.trim());
  ensure(parts.length > 0, "Enter a valid email address", 400);
  return parts.map((item) => validateEmailAddress(item));
}

export function envelopeAddresses(list: string[]): string[] {
  return list.map(extractAddress);
}

function formatAddressField(
  field: AddressObject | AddressObject[] | undefined,
): string {
  if (!field) return "";
  const items = Array.isArray(field) ? field : [field];
  return items
    .map((item) => item.text?.trim())
    .filter(Boolean)
    .join(", ");
}

export async function parseEmailMessage(raw: Buffer): Promise<ParsedEmail> {
  const parsed = await simpleParser(raw);
  const textBody =
    typeof parsed.text === "string" && parsed.text.trim()
      ? parsed.text.trim()
      : typeof parsed.html === "string" && parsed.html.trim()
        ? stripHtml(parsed.html, 36_000)
        : "";
  const snippet = textBody.replace(/\s+/g, " ").trim().slice(0, 240);
  const refs = Array.isArray(parsed.references)
    ? parsed.references.join(" ")
    : typeof parsed.references === "string"
      ? parsed.references
      : undefined;
  const attachments: ParsedAttachment[] = (parsed.attachments ?? [])
    .slice(0, MAX_ATTACHMENTS)
    .map((att) => ({
      name: att.filename || "attachment",
      contentType: att.contentType || "application/octet-stream",
      size: att.size ?? att.content?.length ?? 0,
    }));
  return {
    from: formatAddressField(parsed.from),
    to: formatAddressField(parsed.to),
    cc: formatAddressField(parsed.cc),
    subject: (parsed.subject || "").trim(),
    date: parsed.date ? parsed.date.toUTCString() : "",
    messageId: (parsed.messageId || "").trim(),
    threadHeaders: {
      ...(parsed.inReplyTo ? { inReplyTo: parsed.inReplyTo } : {}),
      ...(refs ? { references: refs } : {}),
    },
    body: textBody,
    snippet,
    attachments,
  };
}

export async function composeEmailMessage(
  input: ComposeEmailInput,
): Promise<{ raw: Buffer; messageId: string; to: string[]; cc: string[] }> {
  const from = validateEmailAddress(input.from);
  const to = parseAddressList(input.to);
  const cc = input.cc?.trim() ? parseAddressList(input.cc) : [];
  const subject = (input.subject ?? "").replace(/[\r\n\x00]/g, " ").trim();
  const domain = extractAddress(from).split("@")[1] || "localhost";
  const messageId = `<${randomUUID()}@${domain}>`;
  const composer = new MailComposer({
    from,
    to,
    ...(cc.length ? { cc } : {}),
    subject,
    text: input.body,
    messageId,
    ...(input.inReplyTo ? { inReplyTo: input.inReplyTo } : {}),
    ...(input.references ? { references: input.references } : {}),
  });
  const raw = await new Promise<Buffer>((resolve, reject) => {
    composer.compile().build((error, message) => {
      if (error) reject(error);
      else resolve(message);
    });
  });
  return { raw, messageId, to, cc };
}
