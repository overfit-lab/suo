import net from "node:net";
import type { Duplex } from "node:stream";
import { Problem } from "../storage/index.ts";
import { EMAIL_DEFAULT_PORTS, type EmailTlsMode } from "../contracts/email.ts";
import {
  connectMailSocket,
  upgradeMailSocket,
  type MailTransport,
} from "./transport.ts";

export interface ImapFolderInfo {
  name: string;
  role: string | null;
}

export interface ImapSelectInfo {
  uidValidity: number;
  uidNext: number;
}

export type ImapTransport = MailTransport;

const ROLES: Record<string, string> = {
  "\\drafts": "drafts",
  "\\sent": "sent",
  "\\trash": "trash",
  "\\junk": "junk",
  "\\all": "all",
  "\\archive": "archive",
  "\\flagged": "flagged",
};

function defaultConnect(host: string, port: number, timeoutMs: number, tlsMode?: EmailTlsMode) {
  return connectMailSocket(host, port, timeoutMs, tlsMode, "IMAP");
}

export function quoteImap(value: string) {
  if (!value || /[\x00-\x1f\x7f]/.test(value))
    throw new Problem("Invalid IMAP argument");
  return '"' + value.replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"';
}

export function encodeImapFolder(name: string) {
  let out = "";
  let pending = "";
  const flush = () => {
    if (!pending) return;
    const utf16be = Buffer.alloc(pending.length * 2);
    for (let i = 0; i < pending.length; i++) {
      utf16be.writeUInt16BE(pending.charCodeAt(i), i * 2);
    }
    const b64 = utf16be
      .toString("base64")
      .replace(/=+$/, "")
      .replace(/\//g, ",");
    out += `&${b64}-`;
    pending = "";
  };
  for (const ch of name) {
    const code = ch.charCodeAt(0);
    if (code >= 0x20 && code <= 0x7e) {
      flush();
      out += ch === "&" ? "&-" : ch;
    } else {
      pending += ch;
    }
  }
  flush();
  return out;
}

export function decodeImapFolder(name: string) {
  return name.replace(/&([A-Za-z0-9+,]*)-/g, (_, part: string) => {
    if (!part) return "&";
    const pad = "=".repeat((4 - (part.length % 4)) % 4);
    const buf = Buffer.from(part.replace(/,/g, "/") + pad, "base64");
    let out = "";
    for (let i = 0; i + 1 < buf.length; i += 2) {
      out += String.fromCharCode(buf.readUInt16BE(i));
    }
    return out;
  });
}

interface ImapResponse {
  lines: string[];
  literals: { line: string; data: Buffer }[];
  status: string;
}

const MAX_IMAP_BUFFER = 16 * 1024 * 1024;

function literalAtEnd(line: string) {
  const match = /\{(\d+)(\+)?\}$/.exec(line);
  return match
    ? { size: Number.parseInt(match[1], 10), nonSync: Boolean(match[2]) }
    : undefined;
}

export class ImapClient {
  #socket: Duplex;
  #timeoutMs: number;
  #buffer = Buffer.alloc(0);
  #waiters: (() => void)[] = [];
  #ended = false;
  #error?: Error;
  #seq = 0;
  capabilities = new Set<string>();

  #onData = (chunk: Buffer) => {
    if (this.#buffer.length + chunk.length > MAX_IMAP_BUFFER) {
      this.#fail(new Problem("IMAP response exceeded buffer limit"));
      return;
    }
    this.#buffer = Buffer.concat([this.#buffer, chunk]);
    this.#wake();
  };

  #onError = (err: Error) => this.#fail(err);

  #onClose = () => {
    this.#ended = true;
    this.#wake();
  };

  private constructor(socket: Duplex, timeoutMs: number) {
    this.#socket = socket;
    this.#timeoutMs = timeoutMs;
    this.#attachSocket();
  }

  #attachSocket() {
    this.#socket.on("data", this.#onData);
    this.#socket.on("error", this.#onError);
    this.#socket.on("close", this.#onClose);
  }

  #detachSocket() {
    this.#socket.off("data", this.#onData);
    this.#socket.off("error", this.#onError);
    this.#socket.off("close", this.#onClose);
  }

  #fail(err: Error) {
    if (!this.#error) this.#error = err;
    this.#ended = true;
    this.#socket.destroy();
    this.#wake();
  }

  static async connect(
    host: string,
    options: {
      port?: number;
      timeoutMs?: number;
      transport?: ImapTransport;
      tls?: EmailTlsMode;
    } = {},
  ) {
    const timeoutMs = options.timeoutMs ?? 30_000;
    const tlsMode = options.tls ?? "implicit";
    const port = options.port ?? EMAIL_DEFAULT_PORTS[tlsMode].imap;
    const custom = Boolean(options.transport);
    const connect = options.transport ?? defaultConnect;
    const socket = await connect(host, port, timeoutMs, tlsMode);
    let client = new ImapClient(socket, timeoutMs);
    try {
      const greeting = await client.#readLine();
      if (!/^\*\s+(OK|PREAUTH)\b/i.test(greeting))
        throw new Problem("IMAP server did not accept connection");
      client.#recordCapabilityLine(greeting);
      if (tlsMode === "starttls") {
        await client.#negotiateStartTls(host, !custom, timeoutMs);
      }
      return client;
    } catch (error) {
      client.close();
      throw error;
    }
  }

  #wake() {
    for (const fn of this.#waiters.splice(0)) fn();
  }

  #waitForData() {
    if (this.#error) return Promise.reject(this.#error);
    if (this.#ended)
      return Promise.reject(new Problem("IMAP connection closed"));
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        const err = new Problem("IMAP read timed out");
        this.#fail(err);
        reject(err);
      }, this.#timeoutMs);
      timer.unref();
      this.#waiters.push(() => {
        clearTimeout(timer);
        if (this.#error) reject(this.#error);
        else resolve();
      });
    });
  }

  async #readLine(): Promise<string> {
    while (true) {
      const idx = this.#buffer.indexOf("\r\n");
      if (idx !== -1) {
        const line = this.#buffer.subarray(0, idx).toString("latin1");
        this.#buffer = this.#buffer.subarray(idx + 2);
        return line;
      }
      await this.#waitForData();
    }
  }

  async #readBytes(size: number): Promise<Buffer> {
    if (size > MAX_IMAP_BUFFER) throw new Problem("IMAP literal exceeded buffer limit");
    while (this.#buffer.length < size) {
      await this.#waitForData();
    }
    const out = Buffer.from(this.#buffer.subarray(0, size));
    this.#buffer = this.#buffer.subarray(size);
    return out;
  }

  #write(data: string | Buffer) {
    return new Promise<void>((resolve, reject) => {
      this.#socket.write(data, (err) => (err ? reject(err) : resolve()));
    });
  }

  #recordCapabilityLine(line: string) {
    const match =
      /^\*\s+CAPABILITY\s+(.*)$/i.exec(line) ??
      /\[CAPABILITY\s+([^\]]*)\]/i.exec(line);
    if (!match) return;
    for (const token of match[1].trim().split(/\s+/)) {
      if (token) this.capabilities.add(token.toUpperCase());
    }
  }

  async #ensureCapabilities() {
    if (this.capabilities.size) return;
    const res = await this.command("CAPABILITY");
    for (const line of [...res.lines, res.status]) this.#recordCapabilityLine(line);
  }

  async #refreshCapabilities() {
    this.capabilities.clear();
    const res = await this.command("CAPABILITY");
    for (const line of [...res.lines, res.status]) this.#recordCapabilityLine(line);
  }

  async #negotiateStartTls(host: string, upgradeSocket: boolean, timeoutMs: number) {
    await this.#ensureCapabilities();
    if (!this.capabilities.has("STARTTLS"))
      throw new Problem("IMAP server does not advertise STARTTLS");
    await this.command("STARTTLS");
    if (upgradeSocket) {
      if (this.#buffer.length)
        throw new Problem("Unexpected IMAP data before TLS handshake");
      this.#detachSocket();
      const upgraded = await upgradeMailSocket(
        this.#socket as net.Socket,
        host,
        timeoutMs,
        "IMAP",
      );
      this.#socket = upgraded;
      this.#ended = false;
      this.#error = undefined;
      this.#attachSocket();
    }
    this.capabilities.clear();
  }

  async #collectResponse(tag: string, challenges: string[] = []): Promise<ImapResponse> {
    const lines: string[] = [];
    const literals: { line: string; data: Buffer }[] = [];
    let challenge = 0;
    while (true) {
      const line = await this.#readLine();
      if (line.startsWith(`${tag} `)) {
        const status = line.slice(tag.length + 1);
        if (!/^OK\b/i.test(status))
          throw new Problem(`IMAP command failed: ${status.slice(0, 160)}`);
        return { lines, literals, status };
      }
      if (line.startsWith("+")) {
        if (challenge >= challenges.length)
          throw new Problem("Unexpected IMAP continuation");
        await this.#write(challenges[challenge++] + "\r\n");
        continue;
      }
      this.#recordCapabilityLine(line);
      let meta = line;
      let lit = literalAtEnd(meta);
      if (lit) {
        do {
          const data = await this.#readBytes(lit.size);
          const tail = await this.#readLine();
          literals.push({ line: `${meta} ${tail}`, data });
          meta = tail;
          lit = literalAtEnd(meta);
        } while (lit);
        continue;
      }
      lines.push(line);
    }
  }

  async command(cmd: string, literal?: Buffer): Promise<ImapResponse> {
    const tag = `A${String(++this.#seq).padStart(4, "0")}`;
    if (literal) {
      const nonSync = this.capabilities.has("LITERAL+");
      await this.#write(
        `${tag} ${cmd} {${literal.length}${nonSync ? "+" : ""}}\r\n`,
      );
      if (!nonSync) {
        const cont = await this.#readLine();
        if (!cont.startsWith("+"))
          throw new Problem("IMAP server refused literal command");
      }
      await this.#write(Buffer.concat([literal, Buffer.from("\r\n")]));
    } else {
      await this.#write(`${tag} ${cmd}\r\n`);
    }
    return this.#collectResponse(tag);
  }

  async #challengeCommand(cmd: string, challenges: string[]) {
    const tag = `A${String(++this.#seq).padStart(4, "0")}`;
    await this.#write(`${tag} ${cmd}\r\n`);
    return this.#collectResponse(tag, challenges);
  }

  async #authPlain(username: string, password: string) {
    const token = Buffer.from(`\0${username}\0${password}`, "utf8").toString("base64");
    if (this.capabilities.has("SASL-IR"))
      await this.#challengeCommand(`AUTHENTICATE PLAIN ${token}`, []);
    else await this.#challengeCommand("AUTHENTICATE PLAIN", [token]);
  }

  async #authLogin(username: string, password: string) {
    const user = Buffer.from(username, "utf8").toString("base64");
    const pass = Buffer.from(password, "utf8").toString("base64");
    await this.#challengeCommand("AUTHENTICATE LOGIN", [user, pass]);
  }

  async login(username: string, password: string) {
    await this.#ensureCapabilities();
    const auth = [...this.capabilities]
      .filter((token) => token.startsWith("AUTH="))
      .map((token) => token.slice(5));
    if (auth.includes("PLAIN")) await this.#authPlain(username, password);
    else if (auth.includes("LOGIN")) await this.#authLogin(username, password);
    else
      await this.command(
        `LOGIN ${quoteImap(username)} ${quoteImap(password)}`,
      );
    try {
      await this.#refreshCapabilities();
    } catch {
      // Capabilities are advisory after authentication.
    }
    if (this.capabilities.has("ID")) {
      try {
        await this.command('ID ("name" "Suo" "version" "1")');
      } catch {
        // Best effort for 163/126 servers.
      }
    }
  }

  async listFolders(): Promise<ImapFolderInfo[]> {
    const res = await this.command('LIST "" "*"');
    const found: ImapFolderInfo[] = [];
    const parseLine = (line: string, literalName?: string) => {
      const match =
        /^\*\s+LIST\s+\(([^)]*)\)\s+(?:"(?:[^"\\]|\\.)*"|NIL)\s*(.*)$/i.exec(
          line,
        );
      if (!match) return;
      const flags = match[1].toLowerCase().split(/\s+/).filter(Boolean);
      if (flags.includes("\\noselect") || flags.includes("\\nonexistent"))
        return;
      let rawName = literalName ?? match[2].trim();
      if (
        rawName.startsWith('"') &&
        rawName.endsWith('"') &&
        rawName.length > 1
      )
        rawName = rawName.slice(1, -1).replace(/\\(.)/g, "$1");
      const name = decodeImapFolder(rawName);
      const role =
        name.toUpperCase() === "INBOX"
          ? "inbox"
          : (flags.map((f) => ROLES[f]).find(Boolean) ?? null);
      found.push({ name: role === "inbox" ? "INBOX" : name, role });
    };
    for (const line of res.lines) parseLine(line);
    for (const lit of res.literals)
      parseLine(lit.line, lit.data.toString("utf8"));
    return found;
  }

  async select(folder: string, readonly = true): Promise<ImapSelectInfo> {
    const verb = readonly ? "EXAMINE" : "SELECT";
    const res = await this.command(
      `${verb} ${quoteImap(encodeImapFolder(folder))}`,
    );
    let uidValidity = 0;
    let uidNext = 0;
    for (const line of [...res.lines, res.status]) {
      const v = /\[UIDVALIDITY\s+(\d+)\]/i.exec(line);
      if (v) uidValidity = Number.parseInt(v[1], 10);
      const n = /\[UIDNEXT\s+(\d+)\]/i.exec(line);
      if (n) uidNext = Number.parseInt(n[1], 10);
    }
    if (uidValidity < 1)
      throw new Problem("Missing UIDVALIDITY in IMAP response");
    return { uidValidity, uidNext: Math.max(1, uidNext) };
  }

  async uidSearch(criteria: string, literal?: Buffer): Promise<number[]> {
    const res = await this.command(`UID SEARCH ${criteria}`, literal);
    const uids = new Set<number>();
    for (const line of res.lines) {
      if (!/^\*\s+SEARCH\b/i.test(line)) continue;
      for (const token of line.replace(/^\*\s+SEARCH\s*/i, "").split(/\s+/)) {
        if (/^\d+$/.test(token)) uids.add(Number.parseInt(token, 10));
      }
    }
    return [...uids].sort((a, b) => a - b);
  }

  async uidFetch(uids: number[], itemSpec: string) {
    if (!uids.length) return new Map<number, { meta: string; body: Buffer }>();
    const res = await this.command(`UID FETCH ${uids.join(",")} ${itemSpec}`);
    const out = new Map<number, { meta: string; body: Buffer }>();
    for (const lit of res.literals) {
      const uidMatch = /\bUID\s+(\d+)/i.exec(lit.line);
      if (uidMatch) {
        out.set(Number.parseInt(uidMatch[1], 10), {
          meta: lit.line,
          body: lit.data,
        });
      }
    }
    return out;
  }

  async uidStore(uid: number, add: boolean, flag: string) {
    await this.command(
      `UID STORE ${uid} ${add ? "+FLAGS" : "-FLAGS"} (${flag})`,
    );
  }

  async uidMove(uid: number, destination: string) {
    const dest = quoteImap(encodeImapFolder(destination));
    if (this.capabilities.has("MOVE")) {
      await this.command(`UID MOVE ${uid} ${dest}`);
      return;
    }
    await this.command(`UID COPY ${uid} ${dest}`);
    await this.command(`UID STORE ${uid} +FLAGS (\\Deleted)`);
    await this.command(
      this.capabilities.has("UIDPLUS") ? `UID EXPUNGE ${uid}` : "EXPUNGE",
    );
  }

  async append(folder: string, flags: string, raw: Buffer) {
    await this.command(
      `APPEND ${quoteImap(encodeImapFolder(folder))} (${flags})`,
      raw,
    );
  }

  async logout() {
    try {
      await this.command("LOGOUT");
    } catch {
      // Ignore logout errors on close.
    } finally {
      this.close();
    }
  }

  close() {
    this.#ended = true;
    this.#detachSocket();
    this.#socket.destroy();
  }
}
