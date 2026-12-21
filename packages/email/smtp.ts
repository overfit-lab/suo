import tls from "node:tls";
import type { Duplex } from "node:stream";
import { Problem } from "../storage/index.ts";

export type SmtpTransport = (
  host: string,
  port: number,
  timeoutMs: number,
) => Promise<Duplex>;

function defaultConnect(host: string, port: number, timeoutMs: number) {
  return new Promise<Duplex>((resolve, reject) => {
    const socket = tls.connect({ host, port, servername: host });
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error("SMTP connection timed out"));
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

const MAX_SMTP_BUFFER = 2 * 1024 * 1024;

class SmtpSession {
  #socket: Duplex;
  #timeoutMs: number;
  #buffer = "";
  #waiters: (() => void)[] = [];
  #ended = false;
  #error?: Error;

  constructor(socket: Duplex, timeoutMs = 30_000) {
    this.#socket = socket;
    this.#timeoutMs = timeoutMs;
    socket.on("data", (chunk: Buffer) => {
      if (this.#buffer.length + chunk.length > MAX_SMTP_BUFFER) {
        this.#fail(new Problem("SMTP response exceeded buffer limit"));
        return;
      }
      this.#buffer += chunk.toString("latin1");
      this.#wake();
    });
    socket.on("error", (err) => this.#fail(err));
    socket.on("close", () => {
      this.#ended = true;
      this.#wake();
    });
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
    if (this.#ended) return Promise.reject(new Problem("SMTP connection closed"));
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
      if (line.length >= 4 && /^\d{3} /.test(line)) {
        return { code: Number.parseInt(line.slice(0, 3), 10), lines };
      }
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

  close() {
    this.#ended = true;
    this.#socket.destroy();
  }
}

export async function sendSmtpMail(input: {
  host: string;
  port?: number;
  timeoutMs?: number;
  username: string;
  password: string;
  from: string;
  to: string[];
  raw: Buffer;
  transport?: SmtpTransport;
}) {
  const timeoutMs = input.timeoutMs ?? 30_000;
  const connect = input.transport ?? defaultConnect;
  const socket = await connect(input.host, input.port ?? 465, timeoutMs);
  const session = new SmtpSession(socket, timeoutMs);
  try {
    const greeting = await session.readResponse();
    if (greeting.code !== 220)
      throw new Problem(`SMTP greeting failed (${greeting.code})`);
    const ehlo = await session.cmd("EHLO suo.local", [250]);
    const authLine = ehlo.lines
      .find((line) => /\bAUTH\b/i.test(line))
      ?.toUpperCase();
    if (authLine?.includes("PLAIN") || !authLine?.includes("LOGIN")) {
      const token = Buffer.from(
        `\0${input.username}\0${input.password}`,
        "utf8",
      ).toString("base64");
      await session.cmd(`AUTH PLAIN ${token}`, [235]);
    } else {
      await session.cmd("AUTH LOGIN", [334]);
      await session.cmd(
        Buffer.from(input.username, "utf8").toString("base64"),
        [334],
      );
      await session.cmd(
        Buffer.from(input.password, "utf8").toString("base64"),
        [235],
      );
    }
    await session.cmd(`MAIL FROM:<${input.from}>`, [250]);
    for (const rcpt of input.to) {
      await session.cmd(`RCPT TO:<${rcpt}>`, [250, 251]);
    }
    await session.cmd("DATA", [354]);
    const stuffed = input.raw
      .toString("ascii")
      .replace(/\r?\n/g, "\r\n")
      .replace(/^\./gm, "..");
    await session.write(`${stuffed}\r\n.\r\n`);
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
