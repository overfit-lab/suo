import {
  extractWeixinIds,
  ITEM_TYPE_TEXT,
  sendMessageItem,
  sendTyping,
  WEIXIN_EXPIRED_HINT,
  weixinSendError,
  weixinStaleContext,
  type WeixinCredentials,
} from "./ilink.ts";
import { uploadWeixinMediaItem } from "./media.ts";
import { chunkWeixinText, type WeixinReplyPayload } from "./messages.ts";
import { saveWeixinContextTokens, type WeixinRecentTexts } from "./state.ts";
import type { Store } from "../storage/index.ts";

const TYPING_INTERVAL_MS = 4_000;

export interface WeixinOutboundOptions {
  store: Store;
  contextTokens: Map<string, string>;
  recentTexts: WeixinRecentTexts;
  getCredentials: () => WeixinCredentials | undefined;
  getSignal: () => AbortSignal | undefined;
  fetchImpl?: typeof fetch;
  onError: (message: string) => void;
}

const errorText = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

export class WeixinOutbound {
  private opts: WeixinOutboundOptions;
  private queues = new Map<string, Promise<void>>();
  private typing = new Map<string, () => void>();

  constructor(opts: WeixinOutboundOptions) {
    this.opts = opts;
  }

  startTyping(userId: string): void {
    this.stopTyping(userId);
    const creds = this.opts.getCredentials();
    const token = this.opts.contextTokens.get(userId);
    if (!creds || !token) return;

    let active = true;
    const pulse = () => {
      if (!active) return;
      const latestCreds = this.opts.getCredentials();
      const latestToken = this.opts.contextTokens.get(userId);
      if (latestCreds && latestToken) {
        void sendTyping(
          latestCreds,
          userId,
          latestToken,
          this.opts.fetchImpl,
          this.opts.getSignal(),
        );
      }
    };
    pulse();
    const timer = setInterval(pulse, TYPING_INTERVAL_MS);
    timer.unref?.();
    const autoStop = setTimeout(() => stop(), 120_000);
    autoStop.unref?.();
    const stop = () => {
      if (!active) return;
      active = false;
      clearInterval(timer);
      clearTimeout(autoStop);
      if (this.typing.get(userId) === stop) {
        this.typing.delete(userId);
      }
    };
    this.typing.set(userId, stop);
  }

  stopTyping(userId: string): void {
    const stop = this.typing.get(userId);
    if (stop) stop();
  }

  stopAllTyping(): void {
    for (const stop of this.typing.values()) stop();
    this.typing.clear();
  }

  enqueue(payload: WeixinReplyPayload): void {
    const { userId } = payload;
    this.stopTyping(userId);
    const prev = this.queues.get(userId) ?? Promise.resolve();
    const next = prev
      .catch(() => {})
      .then(() => this.deliver(payload))
      .catch((error) => this.opts.onError(errorText(error)))
      .finally(() => {
        if (this.queues.get(userId) === next) {
          this.queues.delete(userId);
        }
      });
    this.queues.set(userId, next);
  }

  async drain(): Promise<void> {
    this.stopAllTyping();
    await Promise.allSettled([...this.queues.values()]);
    this.queues.clear();
  }

  private async deliver(payload: WeixinReplyPayload): Promise<void> {
    const creds = this.opts.getCredentials();
    if (!creds?.botToken) return;
    for (const chunk of chunkWeixinText(payload.text)) {
      await this.sendWithTokenFallback(creds, payload.userId, {
        type: ITEM_TYPE_TEXT,
        text_item: { text: chunk },
      });
    }
    for (const file of payload.files) {
      const mediaItem = await uploadWeixinMediaItem(
        creds,
        payload.userId,
        file.filePath,
        file.fileName,
        this.opts.fetchImpl,
        this.opts.getSignal(),
      );
      await this.sendWithTokenFallback(creds, payload.userId, mediaItem);
    }
  }

  private async sendWithTokenFallback(
    creds: WeixinCredentials,
    userId: string,
    item: Record<string, unknown>,
  ): Promise<void> {
    const token = this.opts.contextTokens.get(userId) || "";
    const send = async (ctxToken: string) => {
      const { clientId, response } = await sendMessageItem(
        creds,
        userId,
        ctxToken,
        item,
        this.opts.fetchImpl,
        this.opts.getSignal(),
      );
      const err = weixinSendError(response);
      if (!err) {
        const text =
          item.type === ITEM_TYPE_TEXT &&
          typeof (item.text_item as { text?: string } | undefined)?.text ===
            "string"
            ? (item.text_item as { text: string }).text
            : "";
        if (text) {
          const msgObj =
            response.msg && typeof response.msg === "object"
              ? (response.msg as Record<string, unknown>)
              : undefined;
          this.opts.recentTexts.remember(
            [
              clientId,
              ...extractWeixinIds(response),
              ...extractWeixinIds(msgObj),
            ],
            text,
          );
        }
        return;
      }
      if (weixinStaleContext(response)) {
        if (ctxToken) {
          if (this.opts.contextTokens.get(userId) === ctxToken) {
            this.opts.contextTokens.delete(userId);
            saveWeixinContextTokens(this.opts.store, this.opts.contextTokens);
          }
          await send("");
          return;
        }
        throw new Error(WEIXIN_EXPIRED_HINT);
      }
      throw new Error(err);
    };
    await send(token);
  }
}
