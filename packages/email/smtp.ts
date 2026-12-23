import net from "node:net";
import type { Duplex } from "node:stream";
import { Problem } from "../storage/index.ts";
import {
  EMAIL_DEFAULT_PORTS,
  type EmailTlsMode,
} from "../contracts/email.ts";
import {
  connectMailSocket,
  upgradeMailSocket,
  type MailTransport,
} from "./transport.ts";

export type SmtpTransport = MailTransport;

function defaultConnect(
  host: string,
  port: number,
  timeoutMs: number,
  tlsMode?: EmailTlsMode,
) {
  return connectMailSocket(host, port, timeoutMs, tlsMode, "SMTP");
}

const MAX_SMTP_BUFFER = 2 * 1024 * 1024;

class SmtpSession {
  #socket: Duplex;
  #timeoutMs: number;
  #buffer = "";
  #waiters: (() => void)[] = [];
  #ended = false;
  #error?: Error;

  #onData = (chunk: Buffer) => {
    if (this.#buffer.length + chunk.length > MAX_SMTP_BUFFER) {
      this.#fail(new Problem("SMTP response exceeded buffer limit"));
      return;
    }
    this.#buffer += chunk.toString("latin1");
    this.#wake();
  };

  #onError = (err: Error) => this.#fail(err);

  #onClose = () => {
    this.#ended = true;
    this.#wake();
  };

  constructor(socket: Duplex, timeoutMs = 30_000) {
    this.#socket = socket;
    this.#timeoutMs = timeoutMs;
    this.#attach();
  }

  #attach() {
    this.#socket.on("data", this.#onData);
    this.#socket.on("error", this.#onError);
    this.#socket.on("close", this.#onClose);
  }

  #detach() {
    this.#socket.off("data", this.#onData);
    this.#socket.off("error", this.#onError);
    this.#socket.off("close", this.#onClose);
  }

  #wake() {
    for (const fn of this.#waiters.splice(0)) fn();
  }

  #fail(err: Error) {
    if (!this.#error) this.#error = err;
    this.#ended = true;
    this.#socket.destroy();
    this.#wake();
  }

  #wait() {
    if (this.#error) return Promise.reject(this.#error);
    if (this.#ended)
      return Promise.reject(new Problem("SMTP connection closed"));
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        const err = new Problem("SMTP read timed out");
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
        const line = this.#buffer.slice(0, idx);
        this.#buffer = this.#buffer.slice(idx + 2);
        return line;
      }
      await this.#wait();
    }
  }

  async readResponse(): Promise<{ code: number; lines: string[] }> {
    const lines: string[] = [];
    while (true) {
      const line = await this.#readLine();
      lines.push(line);
      if (/^\d{3}(?: |$)/.test(line))
        return { code: Number.parseInt(line.slice(0, 3), 10), lines };
    }
  }

  write(data: string | Buffer) {
    return new Promise<void>((resolve, reject) => {
      this.#socket.write(data, (err) => (err ? reject(err) : resolve()));
    });
  }

  async cmd(line: string, expected: number[]) {
    await this.write(`${line}\r\n`);
    const res = await this.readResponse();
    if (!expected.includes(res.code)) {
      throw new Problem(
        `SMTP rejected command (${res.code}): ${res.lines.at(-1)?.slice(0, 160) ?? ""}`,
      );
    }
    return res;
  }

  async upgradeTls(host: string) {
    if (this.#buffer.length)
      throw new Problem("Unexpected SMTP data before TLS handshake");
    this.#detach();
    const upgraded = await upgradeMailSocket(
      this.#socket as net.Socket,
      host,
      this.#timeoutMs,
      "SMTP",
    );
    this.#socket = upgraded;
    this.#buffer = "";
    this.#ended = false;
    this.#error = undefined;
    this.#attach();
  }

  close() {
    this.#ended = true;
    this.#detach();
    this.#socket.destroy();
  }
}

function smtpCapabilities(lines: string[]) {
  const caps = new Set<string>();
  const auth = new Set<string>();
  for (const line of lines) {
    const text = line.replace(/^\d{3}[- ]/, "").trim();
    if (!text) continue;
    const authLine = /^AUTH(?:=|\s)(.*)$/i.exec(text);
    if (authLine) {
      caps.add("AUTH");
      for (const token of authLine[1].split(/\s+/)) {
        if (token) auth.add(token.toUpperCase());
      }
      continue;
    }
    for (const token of text.split(/\s+/)) {
      const upper = token.toUpperCase();
      const mechanism = /^AUTH=(.+)$/i.exec(upper);
      if (mechanism) {
        caps.add("AUTH");
        auth.add(mechanism[1]);
      } else if (upper) caps.add(upper);
    }
  }
  return { caps, auth };
}

export async function sendSmtpMail(input: {
  host: string;
  port?: number;
  tls?: EmailTlsMode;
  timeoutMs?: number;
  username: string;
  password: string;
  from: string;
  to: string[];
  raw: Buffer;
  transport?: SmtpTransport;
}) {
  const timeoutMs = input.timeoutMs ?? 30_000;
  const tlsMode = input.tls ?? "implicit";
  const port = input.port ?? EMAIL_DEFAULT_PORTS[tlsMode].smtp;
  const connect = input.transport ?? defaultConnect;
  const socket = await connect(input.host, port, timeoutMs, tlsMode);
  const session = new SmtpSession(socket, timeoutMs);
  try {
    const greeting = await session.readResponse();
    if (greeting.code !== 220)
      throw new Problem(`SMTP greeting failed (${greeting.code})`);
    let ehlo = await session.cmd("EHLO suo.local", [250]);
    let capabilities = smtpCapabilities(ehlo.lines);
    if (tlsMode === "starttls") {
      if (!capabilities.caps.has("STARTTLS"))
        throw new Problem("SMTP server does not advertise STARTTLS");
      await session.cmd("STARTTLS", [220]);
      if (!input.transport) await session.upgradeTls(input.host);
      ehlo = await session.cmd("EHLO suo.local", [250]);
      capabilities = smtpCapabilities(ehlo.lines);
    }
    if (capabilities.auth.has("PLAIN")) {
      const token = Buffer.from(
        `\0${input.username}\0${input.password}`,
        "utf8",
      ).toString("base64");
      await session.cmd(`AUTH PLAIN ${token}`, [235]);
    } else if (capabilities.auth.has("LOGIN")) {
      await session.cmd("AUTH LOGIN", [334]);
      await session.cmd(
        Buffer.from(input.username, "utf8").toString("base64"),
        [334],
      );
      await session.cmd(
        Buffer.from(input.password, "utf8").toString("base64"),
        [235],
      );
    } else {
      throw new Problem("SMTP server does not advertise AUTH PLAIN or LOGIN");
    }
    await session.cmd(`MAIL FROM:<${input.from}>`, [250]);
    for (const rcpt of input.to) {
      await session.cmd(`RCPT TO:<${rcpt}>`, [250, 251]);
    }
    await session.cmd("DATA", [354]);
    let message = input.raw
      .toString("ascii")
      .replace(/\r\n|\r|\n/g, "\r\n");
    if (!message.endsWith("\r\n")) message += "\r\n";
    const stuffed = message.replace(/^\./gm, "..");
    await session.write(`${stuffed}.\r\n`);
    const done = await session.readResponse();
    if (done.code !== 250)
      throw new Problem(`SMTP message rejected (${done.code})`);
    try {
      await session.cmd("QUIT", [221]);
    } catch {
      // Ignore QUIT errors after successful delivery.
    }
  } finally {
    session.close();
  }
}
