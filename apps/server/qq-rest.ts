import { setTimeout as delay } from "node:timers/promises";
import type { QqOutgoing, QqStoredConfig } from "./qq-types.ts";

export const QQ_TOKEN_URL = "https://bots.qq.com/app/getAppAccessToken";
export const QQ_API_BASE = "https://api.sgroup.qq.com";
export const QQ_SANDBOX_API_BASE = "https://sandbox.api.sgroup.qq.com";

export function qqApiBase(sandbox: boolean) {
  return sandbox ? QQ_SANDBOX_API_BASE : QQ_API_BASE;
}

export interface QqRestOptions {
  appId: string;
  appSecret: string;
  sandbox: boolean;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  attempts?: number;
  timeoutMs?: number;
}

export class QqHttpError extends Error {
  status: number;
  body: string;
  constructor(status: number, body: string) {
    super(`QQ 接口返回 ${status}${body ? "：" + body.slice(0, 200) : ""}`);
    this.name = "QqHttpError";
    this.status = status;
    this.body = body;
  }
}

export class QqRestClient {
  private config: { appId: string; appSecret: string; sandbox: boolean };
  private fetchImpl: typeof fetch;
  private sleep: (ms: number) => Promise<void>;
  private now: () => number;
  private attempts: number;
  private timeoutMs: number;
  private tokenValue = "";
  private tokenExpiresAt = 0;

  constructor(
    options: QqRestOptions | (QqStoredConfig & Partial<QqRestOptions>),
  ) {
    this.config = {
      appId: options.appId,
      appSecret: options.appSecret,
      sandbox: !!options.sandbox,
    };
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.sleep = options.sleep ?? ((ms) => delay(ms));
    this.now = options.now ?? (() => Date.now());
    this.attempts = Math.max(1, options.attempts ?? 3);
    this.timeoutMs = options.timeoutMs ?? 15000;
  }

  async token(force = false): Promise<string> {
    if (!force && this.tokenValue && this.now() < this.tokenExpiresAt)
      return this.tokenValue;
    const data = await this.retry(async () => {
      const response = await this.fetchImpl(QQ_TOKEN_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          appId: this.config.appId,
          clientSecret: this.config.appSecret,
        }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      if (!response.ok)
        throw new QqHttpError(response.status, await response.text());
      return (await response.json()) as any;
    });
    const token = String(data?.access_token || "");
    if (!token) throw new Error("QQ 接口未返回 access_token");
    const expires = Number(data?.expires_in || 7200);
    this.tokenValue = token;
    this.tokenExpiresAt = this.now() + Math.max(30, expires - 60) * 1000;
    return token;
  }

  async send(message: QqOutgoing): Promise<void> {
    const body: Record<string, unknown> = {
      content: message.text,
      msg_type: 0,
    };
    if (message.passive && message.msgId) {
      body.msg_id = message.msgId;
      body.msg_seq = message.msgSeq;
    }
    const path = `/v2/users/${encodeURIComponent(message.openid)}/messages`;
    try {
      await this.sendOnce(path, body, false);
    } catch (error) {
      if (error instanceof QqHttpError && error.status === 401) {
        await this.sendOnce(path, body, true);
        return;
      }
      throw error;
    }
  }

  private async sendOnce(
    path: string,
    body: Record<string, unknown>,
    refreshToken: boolean,
  ) {
    const token = await this.token(refreshToken);
    await this.retry(async () => {
      const response = await this.fetchImpl(
        qqApiBase(this.config.sandbox) + path,
        {
          method: "POST",
          headers: {
            authorization: `QQBot ${token}`,
            "content-type": "application/json",
          },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(this.timeoutMs),
        },
      );
      if (!response.ok)
        throw new QqHttpError(response.status, await response.text());
      const text = await response.text();
      if (text) {
        try {
          JSON.parse(text);
        } catch {}
      }
    });
  }

  private async retry<T>(task: () => Promise<T>): Promise<T> {
    let last: unknown;
    for (let attempt = 0; attempt < this.attempts; attempt++) {
      try {
        return await task();
      } catch (error) {
        last = error;
        const retryable =
          !(error instanceof QqHttpError) ||
          error.status === 429 ||
          error.status >= 500;
        if (!retryable || attempt === this.attempts - 1) throw error;
        await this.sleep(250 * 2 ** attempt);
      }
    }
    throw last;
  }
}
