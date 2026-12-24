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
  isEmailConfigured,
  parseMessageHandle,
  readEmailConfig,
  readEmailCursors,
  resolveConfiguredFolder,
  writeEmailConfig,
  writeEmailCursor,
  type EmailConfig,
} from "./config.ts";
import { ImapClient, quoteImap, type ImapTransport } from "./imap.ts";
import { composeMessage, parseMessage, validateEmailAddress } from "./mime.ts";
import { sendSmtpMail, type SmtpTransport } from "./smtp.ts";

const FETCH_BYTES = 256 * 1024;
const BATCH = 20;
const POLL_INTERVAL_MS = 60_000;
const MAX_BACKOFF_MS = 300_000;

export class EmailService implements ConfigurableChannelRuntime<EmailStatus, EmailConfigureInput> {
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
  imapTransport?: ImapTransport;
  smtpTransport?: SmtpTransport;
  imapPort?: number;
  smtpPort?: number;
  imapTls?: EmailTlsMode;
  smtpTls?: EmailTlsMode;

  constructor(
    s: Store,
    credentials: Credentials,
    options: {
      imapTransport?: ImapTransport;
      smtpTransport?: SmtpTransport;
      imapPort?: number;
      smtpPort?: number;
      imapTls?: EmailTlsMode;
      smtpTls?: EmailTlsMode;
    } = {},
  ) {
    this.#s = s;
    this.#credentials = credentials;
    this.imapTransport = options.imapTransport;
    this.smtpTransport = options.smtpTransport;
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

  #requireConfig() {
    const cfg = readEmailConfig(this.#s, this.#credentials);
    ensure(cfg.enabled, "Email is not enabled", 403);
    ensure(
      isEmailConfigured(cfg),
      "Configure email account, IMAP/SMTP hosts and password first",
      400,
    );
    return cfg;
  }

  status(): EmailStatus {
    const cfg = readEmailConfig(this.#s, this.#credentials);
    const configured = isEmailConfigured(cfg);
    return {
      enabled: cfg.enabled,
      configured,
      running: cfg.enabled && configured && !this.#stopped,
      connected: cfg.enabled && configured && this.#connected,
      username: cfg.username,
      imapHost: cfg.imapHost,
      smtpHost: cfg.smtpHost,
      imapPort: this.imapPort ?? cfg.imapPort,
      smtpPort: this.smtpPort ?? cfg.smtpPort,
      imapTls: this.imapTls ?? cfg.imapTls,
      smtpTls: this.smtpTls ?? cfg.smtpTls,
      folders: cfg.folders,
      drafts: cfg.drafts,
      passwordSource: cfg.passwordSource,
      lastChecked: this.#lastChecked,
      ...(this.#lastError ? { lastError: this.#lastError } : {}),
    };
  }

  async configure(raw: EmailConfigureInput): Promise<EmailStatus> {
    const cfg = writeEmailConfig(this.#s, this.#credentials, raw);
    if (!cfg.enabled || !isEmailConfigured(cfg)) {
      this.#connected = false;
      if (!cfg.enabled) this.#lastError = undefined;
      return this.status();
    }
    this.#stopped = false;
    try {
      await this.#withImap(cfg, undefined, true, async () => {});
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
    return this.status();
  }

  async #withImap<T>(
    cfg: EmailConfig,
    folder: string | undefined,
    readonly: boolean,
    fn: (
      client: ImapClient,
      info?: { uidValidity: number; uidNext: number },
    ) => Promise<T>,
  ): Promise<T> {
    const client = await ImapClient.connect(cfg.imapHost, {
      port: this.imapPort ?? cfg.imapPort,
      tls: this.imapTls ?? cfg.imapTls,
      transport: this.imapTransport,
    });
    try {
      await client.login(cfg.username, cfg.password);
      const info = folder ? await client.select(folder, readonly) : undefined;
      return await fn(client, info);
    } finally {
      await client.logout();
    }
  }

  async listFolders() {
    const cfg = this.#requireConfig();
    const configured = cfg.folders.map((name) => ({
      id: folderKey(cfg.imapHost, cfg.username, name),
      name,
    }));
    const remote = await this.#withImap(cfg, undefined, true, (client) =>
      client.listFolders(),
    );
    return { folders: configured, allFolders: remote, drafts: cfg.drafts };
  }

  async searchMailbox(folderOrId?: string, query = "", limit = BATCH) {
    const cfg = this.#requireConfig();
    const folder = resolveConfiguredFolder(cfg, folderOrId);
    const key = folderKey(cfg.imapHost, cfg.username, folder);
    const cap = Math.max(1, Math.min(50, Math.trunc(limit || BATCH)));
    const cleanQuery = query.trim();
    ensure(!/[\r\n\x00]/.test(cleanQuery), "Use a single line of text", 400);

    return this.#withImap(cfg, folder, true, async (client, info) => {
      const uids = cleanQuery
        ? /^[\x20-\x7e]+$/.test(cleanQuery)
          ? await client.uidSearch(`TEXT ${quoteImap(cleanQuery)}`)
          : await client.uidSearch(
              "CHARSET UTF-8 TEXT",
              Buffer.from(cleanQuery, "utf8"),
            )
        : await client.uidSearch("ALL");
      const newest = uids.slice(-cap).reverse();
      const fetched = await client.uidFetch(
        newest,
        `(UID FLAGS BODY.PEEK[]<0.${FETCH_BYTES}>)`,
      );
      const messages = newest.flatMap((uid) => {
        const entry = fetched.get(uid);
        if (!entry) return [];
        const parsed = parseMessage(entry.body.subarray(0, FETCH_BYTES));
        const { body: _body, ...summary } = parsed;
        return [
          {
            ...summary,
            id: `${key}:${info!.uidValidity}:${uid}`,
            folder,
            uid,
            unread: !/\\Seen\b/i.test(entry.meta),
          },
        ];
      });
      return { folder, found: uids.length, messages };
    });
  }

  async readMessage(handle: string) {
    const cfg = this.#requireConfig();
    const { key, folder, validity, uid } = parseMessageHandle(cfg, handle);
    return this.#withImap(cfg, folder, true, async (client, info) => {
      ensure(
        info!.uidValidity === validity,
        "Folder changed; search the mailbox again",
        409,
      );
      const fetched = await client.uidFetch(
        [uid],
        `(UID FLAGS BODY.PEEK[]<0.${FETCH_BYTES}>)`,
      );
      const entry = fetched.get(uid);
      ensure(entry, "Message no longer available in this folder", 404);
      const parsed = parseMessage(entry.body.subarray(0, FETCH_BYTES));
      return {
        ...parsed,
        id: `${key}:${validity}:${uid}`,
        folder,
        uid,
        unread: !/\\Seen\b/i.test(entry.meta),
      };
    });
  }

  async markRead(handle: string, read = true) {
    const cfg = this.#requireConfig();
    const { folder, validity, uid } = parseMessageHandle(cfg, handle);
    await this.#withImap(cfg, folder, false, async (client, info) => {
      ensure(
        info!.uidValidity === validity,
        "Folder changed; search the mailbox again",
        409,
      );
      await client.uidStore(uid, read, "\\Seen");
    });
    return { id: handle, read };
  }

  async moveFolder(handle: string, destination: string) {
    const cfg = this.#requireConfig();
    const dest = resolveConfiguredFolder(cfg, destination);
    const { folder, validity, uid } = parseMessageHandle(cfg, handle);
    ensure(dest !== folder, "Choose a different destination folder", 400);
    await this.#withImap(cfg, folder, false, async (client, info) => {
      ensure(
        info!.uidValidity === validity,
        "Folder changed; search the mailbox again",
        409,
      );
      await client.uidMove(uid, dest);
    });
    return { id: handle, destination: dest };
  }

  async createDraft(input: {
    to?: string;
    cc?: string;
    subject?: string;
    body: string;
    replyTo?: string;
  }) {
    const cfg = this.#requireConfig();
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
    ensure(to, "Specify a recipient address or replyTo message ID", 400);
    const mail = composeMessage({
      from: cfg.username,
      to,
      cc: input.cc,
      subject,
      body: input.body,
      inReplyTo: inReplyTo || undefined,
      references: references || undefined,
    });
    await this.#withImap(cfg, undefined, false, async (client) => {
      await client.append(cfg.drafts, "\\Draft \\Seen", mail.raw);
    });
    return {
      saved: true,
      folder: cfg.drafts,
      to,
      subject,
      messageId: mail.messageId,
    };
  }

  async sendEmail(input: {
    to: string;
    cc?: string;
    subject: string;
    body: string;
  }) {
    const cfg = this.#requireConfig();
    const mail = composeMessage({
      from: cfg.username,
      to: input.to,
      cc: input.cc,
      subject: input.subject,
      body: input.body,
    });
    const recipients = [
      validateEmailAddress(input.to),
      ...(input.cc?.trim() ? [validateEmailAddress(input.cc)] : []),
    ];
    await sendSmtpMail({
      host: cfg.smtpHost,
      port: this.smtpPort ?? cfg.smtpPort,
      tls: this.smtpTls ?? cfg.smtpTls,
      username: cfg.username,
      password: cfg.password,
      from: cfg.username,
      to: recipients,
      raw: mail.raw,
      transport: this.smtpTransport,
    });
    return { to: input.to, messageId: mail.messageId };
  }

  async pollOnce(now = Date.now()) {
    const cfg = readEmailConfig(this.#s, this.#credentials);
    if (!cfg.enabled || !isEmailConfigured(cfg)) return [];
    const cursors = readEmailCursors(this.#s);
    let online = true;
    const received: Record<string, unknown>[] = [];
    const changed = new Map<string, [number, number]>();

    for (const folder of cfg.folders) {
      const key = folderKey(cfg.imapHost, cfg.username, folder);
      const previous = cursors[key];
      try {
        const result = await this.#withImap(
          cfg,
          folder,
          true,
          async (client, info) => {
            const validity = info!.uidValidity;
            if (!previous) {
              return {
                cursor: [validity, Math.max(0, info!.uidNext - 1)] as [
                  number,
                  number,
                ],
                messages: [] as Record<string, unknown>[],
              };
            }
            const [oldValidity, oldWatermark] = previous;
            const watermark = oldValidity === validity ? oldWatermark : 0;
            const uids = await client.uidSearch(`UID ${watermark + 1}:*`);
            const pending = uids.filter((uid) => uid > watermark).slice(0, BATCH);
            const fetched = await client.uidFetch(
              pending,
              `(UID FLAGS BODY.PEEK[]<0.${FETCH_BYTES}>)`,
            );
            const messages = pending.flatMap((uid) => {
              const entry = fetched.get(uid);
              if (!entry) return [];
              const parsed = parseMessage(entry.body.subarray(0, FETCH_BYTES));
              const { body: _body, ...summary } = parsed;
              return [{ ...summary, id: `${key}:${validity}:${uid}`, folder, uid }];
            });
            return {
              cursor: [
                validity,
                pending.length ? pending[pending.length - 1] : watermark,
              ] as [number, number],
              messages,
            };
          },
        );
        if (
          !previous ||
          previous[0] !== result.cursor[0] ||
          previous[1] !== result.cursor[1]
        ) {
          cursors[key] = result.cursor;
          changed.set(key, result.cursor);
        }
        for (const msg of result.messages) {
          received.push(msg);
          const title = `${msg.from || "新邮件"} · ${msg.subject || "(无主题)"}`.slice(
            0,
            120,
          );
          const snippet = String(msg.snippet || "").slice(0, 500);
          enqueue(this.#s, mainConversationId, {
            kind: "email.message",
            id: String(msg.id),
            source: "email",
            occurredAt: now,
            title,
            folder: String(msg.folder),
            from: String(msg.from || ""),
            subject: String(msg.subject || ""),
            messageHandle: String(msg.id),
            notice: {
              title,
              body: snippet || `[${msg.folder}]`,
              sourceLabel: `电子邮件 · ${msg.folder}`.slice(0, 80),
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
    return received;
  }

  pollDue(now = Date.now()) {
    if (this.#stopped || this.#polling || now < this.#nextPollAt) return;
    const cfg = readEmailConfig(this.#s, this.#credentials);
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
