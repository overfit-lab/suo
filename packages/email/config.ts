import { createHash } from "node:crypto";
import {
  EMAIL_DEFAULT_PORTS,
  emailConfigureInput,
  inferEmailHosts,
  type EmailConfigureInput,
  type EmailTlsMode,
} from "../contracts/email.ts";
import { ensure, type Store } from "../storage/index.ts";
import type { Credentials } from "../storage/credentials.ts";
import { validateEmailAddress } from "./codec.ts";

const CURSOR_KIND = "emailCursor";

export interface EmailConfig {
  enabled: boolean;
  username: string;
  imapHost: string;
  smtpHost: string;
  imapPort: number;
  smtpPort: number;
  imapTls: EmailTlsMode;
  smtpTls: EmailTlsMode;
  password: string;
  passwordSource: "local" | "environment" | "none";
  folders: string[];
  drafts: string;
}

/** Bind the stored password to the account and IMAP host it belongs to. */
export function emailCredentialKey(username: string, imapHost: string) {
  const identity = `${username.trim().toLowerCase()}\0${imapHost.trim().toLowerCase()}`;
  return (
    "channel.email.password." +
    createHash("sha256").update(identity).digest("hex").slice(0, 24)
  );
}

export function normalizeFolders(raw?: string[]) {
  const list = (raw?.length ? raw : ["INBOX"])
    .map((f) => f.trim())
    .filter(Boolean)
    .map((f) => (f.toUpperCase() === "INBOX" ? "INBOX" : f));
  return [...new Set(list.length ? list : ["INBOX"])];
}

export function folderKey(imapHost: string, username: string, folder: string) {
  return (
    "mail:" +
    createHash("sha256")
      .update(`${imapHost.toLowerCase()}\0${username}\0${folder}`)
      .digest("hex")
      .slice(0, 24)
  );
}

export function isEmailConfigured(cfg: EmailConfig) {
  return Boolean(cfg.username && cfg.imapHost && cfg.smtpHost && cfg.password);
}

function pick(...values: (string | undefined)[]) {
  for (const value of values) {
    const trimmed = value?.trim();
    if (trimmed) return trimmed;
  }
  return "";
}

function resolveTls(value?: string, envValue?: string): EmailTlsMode {
  return pick(value, envValue).toLowerCase() === "starttls"
    ? "starttls"
    : "implicit";
}

function resolvePort(
  value: string | undefined,
  envValue: string | undefined,
  fallback: number,
) {
  const raw = pick(value, envValue);
  if (!raw) return fallback;
  const port = Number.parseInt(raw, 10);
  return Number.isFinite(port) && port >= 1 && port <= 65535 ? port : fallback;
}

function readFolders(prefs: Record<string, string>) {
  const raw = prefs["email.folders"];
  if (!raw) return normalizeFolders();
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed))
      return normalizeFolders(
        parsed.filter((value): value is string => typeof value === "string"),
      );
  } catch {
    return normalizeFolders(raw.split(","));
  }
  return normalizeFolders();
}

export function readEmailConfig(s: Store, credentials: Credentials): EmailConfig {
  const prefs = s.prefs();
  const username = pick(prefs["email.username"], process.env.EMAIL_USERNAME);
  const inferred = inferEmailHosts(username);
  const imapHost = pick(
    prefs["email.imapHost"],
    process.env.EMAIL_IMAP_HOST,
    inferred.imap,
  );
  const smtpHost = pick(
    prefs["email.smtpHost"],
    process.env.EMAIL_SMTP_HOST,
    inferred.smtp,
  );
  const imapTls = resolveTls(
    prefs["email.imapTls"],
    process.env.EMAIL_IMAP_TLS,
  );
  const smtpTls = resolveTls(
    prefs["email.smtpTls"],
    process.env.EMAIL_SMTP_TLS,
  );
  const imapPort = resolvePort(
    prefs["email.imapPort"],
    process.env.EMAIL_IMAP_PORT,
    EMAIL_DEFAULT_PORTS[imapTls].imap,
  );
  const smtpPort = resolvePort(
    prefs["email.smtpPort"],
    process.env.EMAIL_SMTP_PORT,
    EMAIL_DEFAULT_PORTS[smtpTls].smtp,
  );
  const localPassword =
    username && imapHost
      ? credentials.get(emailCredentialKey(username, imapHost))
      : undefined;
  const envPassword = process.env.EMAIL_PASSWORD;
  const password = localPassword || envPassword || "";
  const passwordSource = localPassword
    ? "local"
    : envPassword
      ? "environment"
      : "none";
  return {
    enabled: prefs["email.enabled"] === "true",
    username,
    imapHost,
    smtpHost,
    imapPort,
    smtpPort,
    imapTls,
    smtpTls,
    password,
    passwordSource,
    folders: readFolders(prefs),
    drafts: (prefs["email.drafts"] || "").trim() || "Drafts",
  };
}

function inferredHostStored(
  stored: string | undefined,
  oldUsername: string,
  which: "imap" | "smtp",
) {
  if (!stored) return false;
  const inferred = inferEmailHosts(oldUsername)[which];
  return (
    Boolean(inferred) && stored.trim().toLowerCase() === inferred.toLowerCase()
  );
}

export function writeEmailConfig(
  s: Store,
  credentials: Credentials,
  raw: EmailConfigureInput,
) {
  const input = emailConfigureInput.parse(raw);
  let cfg!: EmailConfig;
  s.tx(() => {
    const prefs = { ...s.prefs() };
    const oldUsername = pick(
      prefs["email.username"],
      process.env.EMAIL_USERNAME,
    );
    if (input.username !== undefined) {
      const username = input.username.trim();
      if (username) validateEmailAddress(username);
      prefs["email.username"] = username;
      if (inferredHostStored(prefs["email.imapHost"], oldUsername, "imap"))
        delete prefs["email.imapHost"];
      if (inferredHostStored(prefs["email.smtpHost"], oldUsername, "smtp"))
        delete prefs["email.smtpHost"];
    }
    if (input.imapHost !== undefined) {
      const host = input.imapHost.trim();
      if (host) prefs["email.imapHost"] = host;
      else delete prefs["email.imapHost"];
    }
    if (input.smtpHost !== undefined) {
      const host = input.smtpHost.trim();
      if (host) prefs["email.smtpHost"] = host;
      else delete prefs["email.smtpHost"];
    }
    if (input.imapPort !== undefined)
      prefs["email.imapPort"] = String(input.imapPort);
    if (input.smtpPort !== undefined)
      prefs["email.smtpPort"] = String(input.smtpPort);
    if (input.imapTls !== undefined) prefs["email.imapTls"] = input.imapTls;
    if (input.smtpTls !== undefined) prefs["email.smtpTls"] = input.smtpTls;
    if (input.folders !== undefined)
      prefs["email.folders"] = JSON.stringify(normalizeFolders(input.folders));
    if (input.drafts !== undefined) prefs["email.drafts"] = input.drafts.trim();
    if (input.enabled !== undefined)
      prefs["email.enabled"] = input.enabled ? "true" : "false";
    s.patch("preferences", { values: prefs });
    cfg = readEmailConfig(s, credentials);
    if (input.password !== undefined) {
      const key =
        cfg.username && cfg.imapHost
          ? emailCredentialKey(cfg.username, cfg.imapHost)
          : "";
      ensure(key, "Configure the email account and IMAP host first", 400);
      credentials.set(key, input.password);
      cfg = readEmailConfig(s, credentials);
    }
  });
  return cfg;
}

function parseCursor(value: unknown): [number, number] | undefined {
  if (!Array.isArray(value) || value.length < 2) return undefined;
  const validity = Number(value[0]);
  const watermark = Number(value[1]);
  if (!Number.isSafeInteger(validity) || !Number.isSafeInteger(watermark))
    return undefined;
  if (validity < 0 || watermark < 0) return undefined;
  return [validity, watermark];
}

export function readEmailCursors(s: Store): Record<string, [number, number]> {
  const cursors: Record<string, [number, number]> = {};
  for (const row of s.all(CURSOR_KIND)) {
    const cursor = parseCursor([row.validity, row.watermark]);
    if (cursor) cursors[row.id] = cursor;
  }
  return cursors;
}

export function writeEmailCursor(
  s: Store,
  key: string,
  cursor: [number, number],
) {
  s.put(CURSOR_KIND, { validity: cursor[0], watermark: cursor[1] }, key);
}

/**
 * Resolve either a configured folder key (`mail:...`) or any explicit IMAP folder name.
 * Encodes folder name inside handles when outside configured folders so non-polled folders work too.
 */
export function resolveMailboxFolder(cfg: EmailConfig, folderOrId?: string) {
  if (!folderOrId?.trim()) return cfg.folders[0];
  const value = folderOrId.trim();
  ensure(!/[\r\n\x00]/.test(value), "Enter a valid folder name", 400);
  const byId = cfg.folders.find(
    (f) => folderKey(cfg.imapHost, cfg.username, f) === value,
  );
  if (byId) return byId;
  if (value.startsWith("mail:")) {
    ensure(false, "Choose an available folder from email_list_folders", 400);
  }
  return value.toUpperCase() === "INBOX" ? "INBOX" : value;
}

export function formatMessageHandle(
  cfg: EmailConfig,
  folder: string,
  validity: number,
  uid: number,
) {
  const configured = cfg.folders.includes(folder);
  const prefix = configured
    ? folderKey(cfg.imapHost, cfg.username, folder)
    : `folder:${Buffer.from(folder, "utf8").toString("base64url")}`;
  return `${prefix}:${validity}:${uid}`;
}

export function parseMessageHandle(cfg: EmailConfig, handle: string) {
  const match = /^(.+):([1-9][0-9]{0,9}):([1-9][0-9]{0,9})$/.exec(handle);
  ensure(match, "Use a message ID from email_search", 400);
  const [, prefix, validityStr, uidStr] = match;
  let folder: string;
  if (prefix.startsWith("folder:")) {
    folder = Buffer.from(prefix.slice("folder:".length), "base64url").toString(
      "utf8",
    );
    ensure(folder && !/[\r\n\x00]/.test(folder), "Use a message ID from email_search", 400);
  } else {
    folder = resolveMailboxFolder(cfg, prefix);
  }
  return {
    folder,
    validity: Number.parseInt(validityStr, 10),
    uid: Number.parseInt(uidStr, 10),
  };
}
