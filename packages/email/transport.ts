import net from "node:net";
import tls from "node:tls";
import type { Duplex } from "node:stream";
import type { EmailTlsMode } from "../contracts/email.ts";

export type MailTransport = (
  host: string,
  port: number,
  timeoutMs: number,
  tlsMode?: EmailTlsMode,
) => Promise<Duplex>;

export function connectMailSocket(
  host: string,
  port: number,
  timeoutMs: number,
  tlsMode: EmailTlsMode = "implicit",
  label = "Mail",
): Promise<Duplex> {
  return new Promise<Duplex>((resolve, reject) => {
    const socket =
      tlsMode === "starttls"
        ? net.connect({ host, port })
        : tls.connect({ host, port, servername: host });
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error(`${label} connection timed out`));
    }, timeoutMs);
    timer.unref();
    const done = (error?: Error) => {
      clearTimeout(timer);
      socket.off("error", onError);
      if (error) {
        socket.destroy();
        reject(error);
      } else resolve(socket);
    };
    const onError = (error: Error) => done(error);
    socket.once(
      tlsMode === "starttls" ? "connect" : "secureConnect",
      () => done(),
    );
    socket.once("error", onError);
  });
}

export function upgradeMailSocket(
  socket: net.Socket,
  host: string,
  timeoutMs: number,
  label = "Mail",
): Promise<Duplex> {
  return new Promise<Duplex>((resolve, reject) => {
    const secure = tls.connect({ socket, servername: host });
    const timer = setTimeout(() => {
      secure.destroy();
      reject(new Error(`${label} TLS handshake timed out`));
    }, timeoutMs);
    timer.unref();
    const onError = (error: Error) => {
      clearTimeout(timer);
      secure.off("error", onError);
      reject(error);
    };
    secure.once("secureConnect", () => {
      clearTimeout(timer);
      secure.off("error", onError);
      resolve(secure);
    });
    secure.once("error", onError);
  });
}
