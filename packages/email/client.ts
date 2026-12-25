import { ImapFlow } from "imapflow";
import nodemailer from "nodemailer";
import type { EmailConfig } from "./config.ts";
import { ensure } from "../storage/index.ts";

export interface MailboxFolder {
  name: string;
  flags: string[];
}

export interface RawFetchedMessage {
  uid: number;
  seen: boolean;
  raw: Buffer;
}

export interface MailboxSearchResult {
  uidValidity: number;
  found: number;
  messages: RawFetchedMessage[];
}

export interface MailboxPollResult {
  uidValidity: number;
  uidNext: number;
  messages: RawFetchedMessage[];
}

export interface EmailBackend {
  verify(cfg: EmailConfig): Promise<void>;
  listFolders(cfg: EmailConfig): Promise<MailboxFolder[]>;
  search(
    cfg: EmailConfig,
    folder: string,
    query: string,
    limit: number,
  ): Promise<MailboxSearchResult>;
  fetchOne(
    cfg: EmailConfig,
    folder: string,
    validity: number,
    uid: number,
  ): Promise<RawFetchedMessage | undefined>;
  markRead(
    cfg: EmailConfig,
    folder: string,
    validity: number,
    uid: number,
    read: boolean,
  ): Promise<void>;
  moveFolder(
    cfg: EmailConfig,
    folder: string,
    validity: number,
    uid: number,
    destination: string,
  ): Promise<void>;
  appendDraft(cfg: EmailConfig, raw: Buffer): Promise<void>;
  pollFolder(
    cfg: EmailConfig,
    folder: string,
    previous: [number, number] | undefined,
    batchLimit: number,
  ): Promise<MailboxPollResult>;
  sendMail(
    cfg: EmailConfig,
    envelope: { from: string; to: string[] },
    raw: Buffer,
  ): Promise<void>;
}

function createImapClient(cfg: EmailConfig) {
  return new ImapFlow({
    host: cfg.imapHost,
    port: cfg.imapPort,
    secure: cfg.imapTls === "implicit",
    doSTARTTLS: cfg.imapTls === "starttls",
    auth: { user: cfg.username, pass: cfg.password },
    logger: false,
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 30_000,
  });
}

async function withImap<T>(
  cfg: EmailConfig,
  fn: (client: ImapFlow) => Promise<T>,
): Promise<T> {
  const client = createImapClient(cfg);
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.logout().catch(() => client.close());
  }
}

async function fetchUids(
  client: ImapFlow,
  uids: number[],
): Promise<RawFetchedMessage[]> {
  if (!uids.length) return [];
  const byUid = new Map<number, RawFetchedMessage>();
  for await (const msg of client.fetch(
    uids,
    { uid: true, flags: true, source: true },
    { uid: true },
  )) {
    if (!msg.source) continue;
    byUid.set(msg.uid, {
      uid: msg.uid,
      seen: Boolean(msg.flags?.has("\\Seen")),
      raw: Buffer.isBuffer(msg.source) ? msg.source : Buffer.from(msg.source),
    });
  }
  return uids
    .map((uid) => byUid.get(uid))
    .filter((entry): entry is RawFetchedMessage => !!entry);
}

export const defaultEmailBackend: EmailBackend = {
  async verify(cfg) {
    await withImap(cfg, async () => {});
  },

  async listFolders(cfg) {
    return withImap(cfg, async (client) => {
      const list = await client.list();
      return list.map((box) => ({
        name: box.path,
        flags: [...(box.flags ?? [])],
      }));
    });
  },

  async search(cfg, folder, query, limit) {
    return withImap(cfg, async (client) => {
      const lock = await client.getMailboxLock(folder, { readOnly: true });
      try {
        const validity = Number(client.mailbox && client.mailbox.uidValidity);
        const searchResult = await client.search(
          query ? { body: query } : { all: true },
          { uid: true },
        );
        const uids = Array.isArray(searchResult) ? searchResult : [];
        const newest = uids.slice(-limit).reverse();
        const messages = await fetchUids(client, newest);
        return { uidValidity: validity, found: uids.length, messages };
      } finally {
        lock.release();
      }
    });
  },

  async fetchOne(cfg, folder, validity, uid) {
    return withImap(cfg, async (client) => {
      const lock = await client.getMailboxLock(folder, { readOnly: true });
      try {
        const currentValidity = Number(
          client.mailbox && client.mailbox.uidValidity,
        );
        ensure(
          currentValidity === validity,
          "Folder changed; search the mailbox again",
          409,
        );
        const [entry] = await fetchUids(client, [uid]);
        return entry;
      } finally {
        lock.release();
      }
    });
  },

  async markRead(cfg, folder, validity, uid, read) {
    await withImap(cfg, async (client) => {
      const lock = await client.getMailboxLock(folder, { readOnly: false });
      try {
        const currentValidity = Number(
          client.mailbox && client.mailbox.uidValidity,
        );
        ensure(
          currentValidity === validity,
          "Folder changed; search the mailbox again",
          409,
        );
        if (read) await client.messageFlagsAdd(String(uid), ["\\Seen"], { uid: true });
        else await client.messageFlagsRemove(String(uid), ["\\Seen"], { uid: true });
      } finally {
        lock.release();
      }
    });
  },

  async moveFolder(cfg, folder, validity, uid, destination) {
    await withImap(cfg, async (client) => {
      const lock = await client.getMailboxLock(folder, { readOnly: false });
      try {
        const currentValidity = Number(
          client.mailbox && client.mailbox.uidValidity,
        );
        ensure(
          currentValidity === validity,
          "Folder changed; search the mailbox again",
          409,
        );
        await client.messageMove(String(uid), destination, { uid: true });
      } finally {
        lock.release();
      }
    });
  },

  async appendDraft(cfg, raw) {
    await withImap(cfg, async (client) => {
      await client.append(cfg.drafts, raw, ["\\Draft", "\\Seen"]);
    });
  },

  async pollFolder(cfg, folder, previous, batchLimit) {
    return withImap(cfg, async (client) => {
      const lock = await client.getMailboxLock(folder, { readOnly: true });
      try {
        const validity = Number(client.mailbox && client.mailbox.uidValidity);
        const uidNext = Number(client.mailbox && client.mailbox.uidNext);
        if (!previous) {
          return { uidValidity: validity, uidNext, messages: [] };
        }
        const [oldValidity, oldWatermark] = previous;
        const watermark = oldValidity === validity ? oldWatermark : 0;
        const found = await client.search(
          { uid: `${watermark + 1}:*` },
          { uid: true },
        );
        const pending = (Array.isArray(found) ? found : [])
          .filter((uid) => uid > watermark)
          .slice(0, batchLimit);
        const messages = await fetchUids(client, pending);
        return { uidValidity: validity, uidNext, messages };
      } finally {
        lock.release();
      }
    });
  },

  async sendMail(cfg, envelope, raw) {
    const transporter = nodemailer.createTransport({
      host: cfg.smtpHost,
      port: cfg.smtpPort,
      secure: cfg.smtpTls === "implicit",
      requireTLS: cfg.smtpTls === "starttls",
      auth: { user: cfg.username, pass: cfg.password },
      connectionTimeout: 15_000,
      greetingTimeout: 15_000,
      socketTimeout: 30_000,
    });
    try {
      await transporter.sendMail({ envelope, raw });
    } finally {
      transporter.close();
    }
  },
};
