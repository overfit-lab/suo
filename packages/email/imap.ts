import tls from "node:tls";
import type { Duplex } from "node:stream";
import { Problem } from "../storage/index.ts";

export interface ImapFolderInfo {
  name: string;
  role: string | null;
}

export interface ImapSelectInfo {
  uidValidity: number;
  uidNext: number;
}

export type ImapTransport = (
  host: string,
  port: number,
  timeoutMs: number,
) => Promise<Duplex>;

const ROLES: Record<string, string> = {
  "\\drafts": "drafts",
  "\\sent": "sent",
  "\\trash": "trash",
  "\\junk": "junk",
  "\\all": "all",
  "\\archive": "archive",
  "\\flagged": "flagged",
};

function defaultConnect(host: string, port: number, timeoutMs: number) {
  return new Promise<Duplex>((resolve, reject) => {
    const socket = tls.connect({ host, port, servername: host });
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error("IMAP connection timed out"));
    }, timeoutMs);
    socket.once("secureConnect", () => {
      clearTimeout(timer);
      resolve(socket);
    });
    socket.once("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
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

export class ImapClient {
  #socket: Duplex;
  #timeoutMs: number;
  #buffer = Buffer.alloc(0);
  #waiters: (() => void)[] = [];
  #ended = false;
  #error?: Error;
  #seq = 0;
  capabilities = new Set<string>();

  private constructor(socket: Duplex, timeoutMs: number) {
    this.#socket = socket;
    this.#timeoutMs = timeoutMs;
    socket.on("data", (chunk: Buffer) => {
      if (this.#buffer.length + chunk.length > MAX_IMAP_BUFFER) {
        this.#fail(new Problem("IMAP response exceeded buffer limit"));
        return;
      }
      this.#buffer = Buffer.concat([this.#buffer, chunk]);
      this.#wake();
    });
    socket.on("error", (err) => this.#fail(err));
    socket.on("close", () => {
      this.#ended = true;
      this.#wake();
    });
  }

  #fail(err: Error) {
    if (!this.#error) this.#error = err;
    this.#ended = true;
    this.#socket.destroy();
    this.#wake();
  }

  static async connect(
    host: string,
    options: { port?: number; timeoutMs?: number; transport?: ImapTransport } = {},
  ) {
    const timeoutMs = options.timeoutMs ?? 30_000;
    const connect = options.transport ?? defaultConnect;
    const socket = await connect(host, options.port ?? 993, timeoutMs);
    const client = new ImapClient(socket, timeoutMs);
    const greeting = await client.#readLine();
    if (!greeting.startsWith("* OK") && !greeting.startsWith("* PREAUTH")) {
      client.close();
      throw new Problem("IMAP server did not accept connection");
    }
    return client;
  }

  #wake() {
    const list = this.#waiters.splice(0);
    for (const fn of list) fn();
  }

  #waitForData() {
    if (this.#error) return Promise.reject(this.#error);
    if (this.#ended) return Promise.reject(new Problem("IMAP connection closed"));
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

  async command(cmd: string, literal?: Buffer): Promise<ImapResponse> {
    const tag = `A${String(++this.#seq).padStart(4, "0")}`;
    if (literal) {
      await this.#write(`${tag} ${cmd} {${literal.length}}\r\n`);
      const cont = await this.#readLine();
      if (!cont.startsWith("+")) {
        throw new Problem("IMAP server refused literal command");
      }
      await this.#write(Buffer.concat([literal, Buffer.from("\r\n")]));
    } else {
      await this.#write(`${tag} ${cmd}\r\n`);
    }

    const lines: string[] = [];
    const literals: { line: string; data: Buffer }[] = [];
    while (true) {
      const line = await this.#readLine();
      if (line.startsWith(`${tag} `)) {
        const status = line.slice(tag.length + 1);
        if (!status.startsWith("OK")) {
          throw new Problem(`IMAP command failed: ${status.slice(0, 160)}`);
        }
        return { lines, literals, status };
      }
      const litMatch = /\{(\d+)\}$/.exec(line);
      if (litMatch) {
        const size = Number.parseInt(litMatch[1], 10);
        const data = await this.#readBytes(size);
        const tail = await this.#readLine();
        literals.push({ line: `${line} ${tail}`, data });
      } else {
        lines.push(line);
      }
    }
  }

  async login(username: string, password: string) {
    await this.command(`LOGIN ${quoteImap(username)} ${quoteImap(password)}`);
    try {
      const cap = await this.command("CAPABILITY");
      for (const line of cap.lines) {
        if (line.startsWith("* CAPABILITY ")) {
          for (const token of line.slice(13).split(/\s+/)) {
            if (token) this.capabilities.add(token.toUpperCase());
          }
        }
      }
    } catch {
      // Optional capability refresh.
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
      const match = /^\*\s+LIST\s+\(([^)]*)\)\s+(?:"(?:[^"\\]|\\.)*"|NIL)\s*(.*)$/i.exec(
        line,
      );
      if (!match) return;
      const flags = match[1].toLowerCase().split(/\s+/).filter(Boolean);
      if (flags.includes("\\noselect") || flags.includes("\\nonexistent"))
        return;
      let rawName = literalName ?? match[2].trim();
      if (rawName.startsWith('"') && rawName.endsWith('"') && rawName.length > 1)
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
    if (uidValidity < 1) throw new Problem("Missing UIDVALIDITY in IMAP response");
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
    await this.command(
      `UID MOVE ${uid} ${quoteImap(encodeImapFolder(destination))}`,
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
    this.#socket.destroy();
  }
}
