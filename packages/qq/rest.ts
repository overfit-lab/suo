import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import type { QqOutgoing, QqOutgoingMedia, QqStoredConfig } from "./types.ts";
import { qqMaxUploadBytes, sanitizeQqFileName } from "./media.ts";

export const QQ_TOKEN_URL = "https://bots.qq.com/app/getAppAccessToken";
const QQ_API_BASE = "https://api.sgroup.qq.com";
export const QQ_SANDBOX_API_BASE = "https://sandbox.api.sgroup.qq.com";

export function qqApiBase(sandbox: boolean) {
  return sandbox ? QQ_SANDBOX_API_BASE : QQ_API_BASE;
}

interface QqRestOptions {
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

const QQ_MARKDOWN_ERROR_CODES = new Set([
  22006, 304061, 40034008, 40034009, 40034010, 40034011, 40034124, 40034127,
]);

function errorCode(error: QqHttpError): number {
  try {
    return Number((JSON.parse(error.body) as any)?.code) || 0;
  } catch {
    return 0;
  }
}

/** QQ 明确拒绝 Markdown 内容时允许把同一条消息改为文字消息重发。 */
function isMarkdownRejected(error: unknown): boolean {
  if (!(error instanceof QqHttpError)) return false;
  if (error.status !== 400 && error.status !== 403) return false;
  return (
    QQ_MARKDOWN_ERROR_CODES.has(errorCode(error)) ||
    /markdown/i.test(error.body)
  );
}

function isMarkdownDisabled(error: unknown): boolean {
  if (!(error instanceof QqHttpError)) return false;
  return (
    errorCode(error) === 40034127 ||
    /markdown.{0,6}权限|权限.{0,6}markdown|无.*markdown模板权限/i.test(
      error.body,
    )
  );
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
  private markdownDisabled = false;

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

  async send(message: QqOutgoing) {
    if (message.media) return this.sendMedia(message, message.media);
    const markdown = message.format === "markdown" && !this.markdownDisabled;
    try {
      return await this.sendBody(message, markdown);
    } catch (error) {
      if (!markdown || !isMarkdownRejected(error)) throw error;
      if (isMarkdownDisabled(error)) this.markdownDisabled = true;
      return await this.sendBody(message, false);
    }
  }

  private async sendMedia(message: QqOutgoing, media: QqOutgoingMedia) {
    const bytes = await readFile(media.filePath);
    const maxBytes = qqMaxUploadBytes(media.fileType);
    if (bytes.length > maxBytes)
      throw new Error(
        `发送附件超过 QQ 平台上限（${Math.round(maxBytes / (1024 * 1024))} MB）`,
      );
    const uploadPath = `/v2/users/${encodeURIComponent(message.openid)}/files`;
    const uploadBody: Record<string, unknown> = {
      file_type: media.fileType,
      srv_send_msg: false,
      file_data: bytes.toString("base64"),
    };
    if (media.fileType === 4 && media.fileName)
      uploadBody.file_name = sanitizeQqFileName(media.fileName, "file");
    const uploaded = await this.postJson(uploadPath, uploadBody);
    const fileInfo =
      typeof uploaded?.file_info === "string" ? uploaded.file_info : "";
    if (!fileInfo) throw new Error("QQ 媒体上传未返回 file_info");
    return this.sendMediaInfo(message, fileInfo);
  }

  async sendMediaInfo(message: QqOutgoing, fileInfo: string) {
    const body: Record<string, unknown> = {
      msg_type: 7,
      media: { file_info: fileInfo },
    };
    if (message.passive && message.msgId) {
      body.msg_id = message.msgId;
      body.msg_seq = message.msgSeq;
    }
    const messagePath = `/v2/users/${encodeURIComponent(message.openid)}/messages`;
    return this.postMessage(messagePath, body);
  }

  private body(message: QqOutgoing, markdown: boolean) {
    const body: Record<string, unknown> = markdown
      ? { markdown: { content: message.text }, msg_type: 2 }
      : { content: message.text, msg_type: 0 };
    if (message.passive && message.msgId) {
      body.msg_id = message.msgId;
      body.msg_seq = message.msgSeq;
    }
    return body;
  }

  private async sendBody(message: QqOutgoing, markdown: boolean) {
    const body = this.body(message, markdown);
    const path = `/v2/users/${encodeURIComponent(message.openid)}/messages`;
    return this.postMessage(path, body);
  }

  private async postMessage(path: string, body: Record<string, unknown>) {
    const data = await this.postJson(path, body);
    const index = data?.ext_info?.ref_idx;
    return typeof index === "string" && index ? index : undefined;
  }

  private async postJson(path: string, body: Record<string, unknown>) {
    try {
      return await this.requestOnce(path, body, false);
    } catch (error) {
      if (error instanceof QqHttpError && error.status === 401) {
        return this.requestOnce(path, body, true);
      }
      throw error;
    }
  }

  private async requestOnce(
    path: string,
    body: Record<string, unknown>,
    refreshToken: boolean,
  ): Promise<any> {
    const token = await this.token(refreshToken);
    return this.retry(async () => {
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
      if (!text) return undefined;
      try {
        return JSON.parse(text);
      } catch {
        return undefined;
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
