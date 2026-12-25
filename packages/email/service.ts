import { mainConversationId } from "../contracts/conversation.ts";
import type {
  EmailConfigureInput,
  EmailStatus,
  EmailTlsMode,
} from "../contracts/email.ts";
import type { ConfigurableChannelRuntime } from "../contracts/channels.ts";
import { enqueue } from "../events/index.ts";
import { ensure, type Store } from "../storage/index.ts";
import type { Credentials } from "../storage/credentials.ts";
import {
  folderKey,
  formatMessageHandle,
  isEmailConfigured,
  parseMessageHandle,
  readEmailConfig,
  readEmailCursors,
  resolveMailboxFolder,
  writeEmailConfig,
  writeEmailCursor,
  type EmailConfig,
} from "./config.ts";
import {
  composeEmailMessage,
  envelopeAddresses,
  parseEmailMessage,
} from "./codec.ts";
import { defaultEmailBackend, type EmailBackend } from "./client.ts";

const BATCH = 20;
const POLL_INTERVAL_MS = 60_000;
const MAX_BACKOFF_MS = 300_000;

export class EmailService
  implements ConfigurableChannelRuntime<EmailStatus, EmailConfigureInput>
{
  readonly #s: Store;
  readonly #credentials: Credentials;
  #connected = false;
  #lastChecked: number | null = null;
  #lastError?: string;
  #nextPollAt = 0;
  #backoffMs = POLL_INTERVAL_MS;
  #polling = false;
  #stopped = false;
  readonly id = "email";
  backend: EmailBackend;
  imapPort?: number;
  smtpPort?: number;
  imapTls?: EmailTlsMode;
  smtpTls?: EmailTlsMode;

  constructor(
    s: Store,
    credentials: Credentials,
    options: {
      backend?: EmailBackend;
      imapPort?: number;
      smtpPort?: number;
      imapTls?: EmailTlsMode;
      smtpTls?: EmailTlsMode;
    } = {},
  ) {
    this.#s = s;
    this.#credentials = credentials;
    this.backend = options.backend ?? defaultEmailBackend;
    this.imapPort = options.imapPort;
    this.smtpPort = options.smtpPort;
    this.imapTls = options.imapTls;
    this.smtpTls = options.smtpTls;
  }

  start() {
    this.#stopped = false;
    this.pollDue();
  }

  stop() {
    this.#stopped = true;
    this.#connected = false;
  }

  #effectiveConfig(base = readEmailConfig(this.#s, this.#credentials)): EmailConfig {
    return {
      ...base,
      imapPort: this.imapPort ?? base.imapPort,
      smtpPort: this.smtpPort ?? base.smtpPort,
      imapTls: this.imapTls ?? base.imapTls,
      smtpTls: this.smtpTls ?? base.smtpTls,
    };
  }

  #requireConfig(): EmailConfig {
    const cfg = this.#effectiveConfig();
    ensure(cfg.enabled, "Email is not enabled", 403);
    ensure(
      isEmailConfigured(cfg),
      "Configure email account, IMAP/SMTP hosts and password first",
      400,
    );
    return cfg;
  }

  #emitStatus() {
    this.#s.emit("channel.email", mainConversationId, "email");
  }

  status(): EmailStatus {
    const cfg = this.#effectiveConfig();
    const configured = isEmailConfigured(cfg);
    return {
      enabled: cfg.enabled,
      configured,
      running: cfg.enabled && configured && !this.#stopped,
      connected: cfg.enabled && configured && this.#connected,
      username: cfg.username,
      imapHost: cfg.imapHost,
      smtpHost: cfg.smtpHost,
      imapPort: cfg.imapPort,
      smtpPort: cfg.smtpPort,
      imapTls: cfg.imapTls,
      smtpTls: cfg.smtpTls,
      folders: cfg.folders,
      drafts: cfg.drafts,
      passwordSource: cfg.passwordSource,
      lastChecked: this.#lastChecked,
      ...(this.#lastError ? { lastError: this.#lastError } : {}),
    };
  }

  async configure(raw: EmailConfigureInput): Promise<EmailStatus> {
    const cfg = this.#effectiveConfig(
      writeEmailConfig(this.#s, this.#credentials, raw),
    );
    if (!cfg.enabled || !isEmailConfigured(cfg)) {
      this.#connected = false;
      if (!cfg.enabled) this.#lastError = undefined;
      this.#emitStatus();
      return this.status();
    }
    this.#stopped = false;
    try {
      await this.backend.verify(cfg);
      this.#connected = true;
      this.#lastError = undefined;
      this.#nextPollAt = 0;
      this.#backoffMs = POLL_INTERVAL_MS;
    } catch (error) {
      this.#connected = false;
      this.#lastError = String((error as Error)?.message || error).slice(
        0,
        240,
      );
    }
    this.#emitStatus();
    return this.status();
  }

  async listFolders() {
    const cfg = this.#requireConfig();
    const configured = cfg.folders.map((name) => ({
      id: folderKey(cfg.imapHost, cfg.username, name),
      name,
    }));
    const remote = await this.backend.listFolders(cfg);
    return { folders: configured, allFolders: remote, drafts: cfg.drafts };
  }

  async searchMailbox(folderOrId?: string, query = "", limit = BATCH) {
    const cfg = this.#requireConfig();
    const folder = resolveMailboxFolder(cfg, folderOrId);
    const cap = Math.max(1, Math.min(50, Math.trunc(limit || BATCH)));
    const cleanQuery = query.trim();
    ensure(!/[\r\n\x00]/.test(cleanQuery), "Use a single line of text", 400);

    const { uidValidity, found, messages: rawMessages } =
      await this.backend.search(cfg, folder, cleanQuery, cap);
    const messages = await Promise.all(
      rawMessages.map(async (entry) => {
        const parsed = await parseEmailMessage(entry.raw);
        const { body: _body, ...summary } = parsed;
        return {
          ...summary,
          id: formatMessageHandle(cfg, folder, uidValidity, entry.uid),
          folder,
          uid: entry.uid,
          unread: !entry.seen,
        };
      }),
    );
    return { folder, found, messages };
  }

  async readMessage(handle: string) {
    const cfg = this.#requireConfig();
    const { folder, validity, uid } = parseMessageHandle(cfg, handle);
    const entry = await this.backend.fetchOne(cfg, folder, validity, uid);
    ensure(entry, "Message no longer available in this folder", 404);
    const parsed = await parseEmailMessage(entry.raw);
    return {
      ...parsed,
      id: formatMessageHandle(cfg, folder, validity, uid),
      folder,
      uid,
      unread: !entry.seen,
    };
  }

  async markRead(handle: string, read = true) {
    const cfg = this.#requireConfig();
    const { folder, validity, uid } = parseMessageHandle(cfg, handle);
    await this.backend.markRead(cfg, folder, validity, uid, read);
    return { id: handle, read };
  }

  async moveFolder(handle: string, destination: string) {
    const cfg = this.#requireConfig();
    const dest = resolveMailboxFolder(cfg, destination);
    const { folder, validity, uid } = parseMessageHandle(cfg, handle);
    ensure(dest !== folder, "Choose a different destination folder", 400);
    await this.backend.moveFolder(cfg, folder, validity, uid, dest);
    return { id: handle, destination: dest };
  }

  async #resolveReplyMetadata(input: {
    to?: string;
    subject?: string;
    replyTo?: string;
  }) {
    let to = (input.to || "").trim();
    let subject = (input.subject || "").trim();
    let inReplyTo = "";
    let references = "";
    if (input.replyTo) {
      const original = await this.readMessage(input.replyTo);
      if (!to) {
        const extracted =
          /<([^<>@\s]+@[^<>@\s]+)>/.exec(original.from)?.[1] ?? original.from;
        to = extracted.trim();
      }
      if (!subject) {
        subject = /^re:/i.test(original.subject)
          ? original.subject
          : `Re: ${original.subject}`.trim();
      }
      if (original.messageId) {
        inReplyTo = original.messageId;
        references = [original.threadHeaders.references, original.messageId]
          .filter(Boolean)
          .join(" ");
      }
    }
    return { to, subject, inReplyTo, references };
  }

  async createDraft(input: {
    to?: string;
    cc?: string;
    subject?: string;
    body: string;
    replyTo?: string;
  }) {
    const cfg = this.#requireConfig();
    const { to, subject, inReplyTo, references } =
      await this.#resolveReplyMetadata(input);
    ensure(to, "Specify a recipient address or replyTo message ID", 400);
    const mail = await composeEmailMessage({
      from: cfg.username,
      to,
      cc: input.cc,
      subject,
      body: input.body,
      inReplyTo: inReplyTo || undefined,
      references: references || undefined,
    });
    await this.backend.appendDraft(cfg, mail.raw);
    return {
      saved: true,
      folder: cfg.drafts,
      to,
      subject,
      messageId: mail.messageId,
    };
  }

  async sendEmail(input: {
    to?: string;
    cc?: string;
    subject?: string;
    body: string;
    replyTo?: string;
  }) {
    const cfg = this.#requireConfig();
    const { to, subject, inReplyTo, references } =
      await this.#resolveReplyMetadata(input);
    ensure(to, "Specify a recipient address or replyTo message ID", 400);
    const mail = await composeEmailMessage({
      from: cfg.username,
      to,
      cc: input.cc,
      subject,
      body: input.body,
      inReplyTo: inReplyTo || undefined,
      references: references || undefined,
    });
    const recipients = envelopeAddresses([...mail.to, ...mail.cc]);
    await this.backend.sendMail(
      cfg,
      { from: cfg.username, to: recipients },
      mail.raw,
    );
    return { to, messageId: mail.messageId };
  }

  async pollOnce(now = Date.now()) {
    const cfg = this.#effectiveConfig();
    if (!cfg.enabled || !isEmailConfigured(cfg)) return [];
    const cursors = readEmailCursors(this.#s);
    const prevConnected = this.#connected;
    const prevError = this.#lastError;
    let online = true;
    const received: Record<string, unknown>[] = [];
    const changed = new Map<string, [number, number]>();

    for (const folder of cfg.folders) {
      const key = folderKey(cfg.imapHost, cfg.username, folder);
      const previous = cursors[key];
      try {
        const result = await this.backend.pollFolder(
          cfg,
          folder,
          previous,
          BATCH,
        );
        const validity = result.uidValidity;
        const nextCursor: [number, number] = !previous
          ? [validity, Math.max(0, result.uidNext - 1)]
          : [
              validity,
              result.messages.length
                ? result.messages[result.messages.length - 1].uid
                : previous[0] === validity
                  ? previous[1]
                  : 0,
            ];
        if (
          !previous ||
          previous[0] !== nextCursor[0] ||
          previous[1] !== nextCursor[1]
        ) {
          cursors[key] = nextCursor;
          changed.set(key, nextCursor);
        }
        for (const entry of result.messages) {
          const parsed = await parseEmailMessage(entry.raw);
          const { body: _body, ...summary } = parsed;
          const handle = formatMessageHandle(cfg, folder, validity, entry.uid);
          const msg = { ...summary, id: handle, folder, uid: entry.uid };
          received.push(msg);
          const title = `${msg.from || "新邮件"} · ${msg.subject || "(无主题)"}`.slice(
            0,
            120,
          );
          const snippet = String(msg.snippet || "").slice(0, 500);
          enqueue(this.#s, mainConversationId, {
            kind: "email.message",
            id: handle,
            source: "email",
            occurredAt: now,
            title,
            folder,
            from: String(msg.from || ""),
            subject: String(msg.subject || ""),
            messageHandle: handle,
            notice: {
              title,
              body: snippet || `[${folder}]`,
              sourceLabel: `电子邮件 · ${folder}`.slice(0, 80),
              links: [
                {
                  kind: "page" as const,
                  page: "设置",
                  section: "email",
                  label: "邮箱设置",
                },
              ],
            },
          });
        }
      } catch (error) {
        online = false;
        this.#lastError = String((error as Error)?.message || error).slice(
          0,
          240,
        );
      }
    }

    for (const [key, cursor] of changed)
      writeEmailCursor(this.#s, key, cursor);
    this.#connected = online;
    this.#lastChecked = now;
    if (online) this.#lastError = undefined;
    if (prevConnected !== this.#connected || prevError !== this.#lastError) {
      this.#emitStatus();
    }
    return received;
  }

  pollDue(now = Date.now()) {
    if (this.#stopped || this.#polling || now < this.#nextPollAt) return;
    const cfg = this.#effectiveConfig();
    if (!cfg.enabled || !isEmailConfigured(cfg)) return;
    this.#polling = true;
    void this.pollOnce(now)
      .then(() => {
        this.#backoffMs = this.#connected
          ? POLL_INTERVAL_MS
          : Math.min(MAX_BACKOFF_MS, this.#backoffMs * 2);
        this.#nextPollAt = Date.now() + this.#backoffMs;
      })
      .catch(() => {
        this.#backoffMs = Math.min(MAX_BACKOFF_MS, this.#backoffMs * 2);
        this.#nextPollAt = Date.now() + this.#backoffMs;
      })
      .finally(() => {
        this.#polling = false;
      });
  }
}
