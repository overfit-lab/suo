import { createHash } from "node:crypto";
import {
  emailConfigureInput,
  inferEmailHosts,
  type EmailConfigureInput,
  type EmailWakeMode,
} from "../contracts/email.ts";
import { ensure, type Store } from "../storage/index.ts";
import type { Credentials } from "../storage/credentials.ts";
import { validateEmailAddress } from "./mime.ts";

const CREDENTIAL_KEY = "channel.email.password";

export interface EmailConfig {
  enabled: boolean;
  username: string;
  imapHost: string;
  smtpHost: string;
  password: string;
  passwordSource: "local" | "environment" | "none";
  folders: string[];
  drafts: string;
  wake: EmailWakeMode;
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

export function readEmailConfig(s: Store, credentials: Credentials): EmailConfig {
  const prefs = s.prefs();
  const username = (
    prefs["email.username"] ||
    process.env.EMAIL_USERNAME ||
    ""
  ).trim();
  const inferred = inferEmailHosts(username);
  const imapHost = (
    prefs["email.imapHost"] ||
    process.env.EMAIL_IMAP_HOST ||
    inferred.imap
  ).trim();
  const smtpHost = (
    prefs["email.smtpHost"] ||
    process.env.EMAIL_SMTP_HOST ||
    inferred.smtp
  ).trim();
  const localPassword = credentials.get(CREDENTIAL_KEY);
  const envPassword = process.env.EMAIL_PASSWORD;
  const password = localPassword || envPassword || "";
  const passwordSource = localPassword
    ? "local"
    : envPassword
      ? "environment"
      : "none";
  let folders: string[] = ["INBOX"];
  if (prefs["email.folders"]) {
    try {
      const parsed = JSON.parse(prefs["email.folders"]);
      if (Array.isArray(parsed)) folders = normalizeFolders(parsed);
    } catch {
      folders = normalizeFolders(prefs["email.folders"].split(","));
    }
  }
  const drafts = (prefs["email.drafts"] || "Drafts").trim() || "Drafts";
  const wake: EmailWakeMode = prefs["email.wake"] === "all" ? "all" : "off";
  return {
    enabled: prefs["email.enabled"] === "true",
    username,
    imapHost,
    smtpHost,
    password,
    passwordSource,
    folders,
    drafts,
    wake,
  };
}

export function writeEmailConfig(
  s: Store,
  credentials: Credentials,
  raw: EmailConfigureInput,
) {
  const input = emailConfigureInput.parse(raw);
  const prefs = { ...s.prefs() };
  if (input.username !== undefined) {
    if (input.username) validateEmailAddress(input.username);
    prefs["email.username"] = input.username;
    const inferred = inferEmailHosts(input.username);
    if (input.imapHost === undefined && !prefs["email.imapHost"])
      prefs["email.imapHost"] = inferred.imap;
    if (input.smtpHost === undefined && !prefs["email.smtpHost"])
      prefs["email.smtpHost"] = inferred.smtp;
  }
  if (input.imapHost !== undefined) prefs["email.imapHost"] = input.imapHost;
  if (input.smtpHost !== undefined) prefs["email.smtpHost"] = input.smtpHost;
  if (input.folders !== undefined)
    prefs["email.folders"] = JSON.stringify(normalizeFolders(input.folders));
  if (input.drafts !== undefined) prefs["email.drafts"] = input.drafts;
  if (input.wake !== undefined) prefs["email.wake"] = input.wake;
  if (input.enabled !== undefined)
    prefs["email.enabled"] = input.enabled ? "true" : "false";
  if (input.password !== undefined) {
    credentials.set(CREDENTIAL_KEY, input.password);
  }
  s.patch("preferences", { values: prefs });
  return readEmailConfig(s, credentials);
}

export function readEmailCursors(s: Store): Record<string, [number, number]> {
  const raw = s.prefs()["email.uids"];
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

export function writeEmailCursors(
  s: Store,
  cursors: Record<string, [number, number]>,
) {
  s.patch("preferences", {
    values: { ...s.prefs(), "email.uids": JSON.stringify(cursors) },
  });
}

export function resolveConfiguredFolder(cfg: EmailConfig, folderOrId?: string) {
  if (!folderOrId) return cfg.folders[0];
  const direct = cfg.folders.find((f) => f === folderOrId);
  if (direct) return direct;
  const byId = cfg.folders.find(
    (f) => folderKey(cfg.imapHost, cfg.username, f) === folderOrId,
  );
  ensure(byId, "Choose a configured folder from email_list_folders", 400);
  return byId;
}

export function parseMessageHandle(cfg: EmailConfig, handle: string) {
  const match = /^(.+):([1-9][0-9]{0,9}):([1-9][0-9]{0,9})$/.exec(handle);
  ensure(match, "Use a message ID from email_search", 400);
  const [, key, validityStr, uidStr] = match;
  const folder = resolveConfiguredFolder(cfg, key);
  return {
    key: folderKey(cfg.imapHost, cfg.username, folder),
    folder,
    validity: Number.parseInt(validityStr, 10),
    uid: Number.parseInt(uidStr, 10),
  };
}
