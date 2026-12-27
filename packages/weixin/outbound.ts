import {
  extractWeixinIds,
  fetchTypingTicket,
  ITEM_TYPE_TEXT,
  sendMessageItem,
  sendTypingStatus,
  WEIXIN_EXPIRED_HINT,
  weixinSendError,
  weixinStaleContext,
  type WeixinCredentials,
} from "./ilink.ts";
import { uploadWeixinMediaItem } from "./media.ts";
import { chunkWeixinText, type WeixinReplyPayload } from "./messages.ts";
import { saveWeixinContextTokens, type WeixinRecentTexts } from "./state.ts";
import type { Store } from "../storage/index.ts";

const TYPING_INTERVAL_MS = 10_000;
const TYPING_MAX_MS = 10 * 60_000;

export interface WeixinOutboundOptions {
  store: Store;
  contextTokens: Map<string, string>;
  recentTexts: WeixinRecentTexts;
  getCredentials: () => WeixinCredentials | undefined;
  getSignal: () => AbortSignal | undefined;
  fetchImpl?: typeof fetch;
  onError: (message: string) => void;
}

interface TypingSession {
  stop: (sendCancel: boolean) => void;
  ticket?: string;
}

const errorText = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

export class WeixinOutbound {
  private opts: WeixinOutboundOptions;
  private queues = new Map<string, Promise<void>>();
  private typing = new Map<string, TypingSession>();
  private tickets = new Map<string, { token: string; ticket: string }>();

  constructor(opts: WeixinOutboundOptions) {
    this.opts = opts;
  }

  startTyping(userId: string): void {
    this.stopTyping(userId, false);
    const creds = this.opts.getCredentials();
    const token = this.opts.contextTokens.get(userId);
    if (!creds || !token) return;

    const abort = new AbortController();
    const parentSignal = this.opts.getSignal();
    const onParentAbort = () => abort.abort();
    parentSignal?.addEventListener("abort", onParentAbort, { once: true });

    const session: TypingSession = {
      stop: (sendCancel: boolean) => {
        if (abort.signal.aborted) return;
        abort.abort();
        clearInterval(timer);
        clearTimeout(autoStop);
        parentSignal?.removeEventListener("abort", onParentAbort);
        if (this.typing.get(userId) === session) {
          this.typing.delete(userId);
        }
        if (sendCancel && session.ticket) {
          const latestCreds = this.opts.getCredentials();
          if (latestCreds) {
            void sendTypingStatus(
              latestCreds,
              userId,
              session.ticket,
              2,
              this.opts.fetchImpl,
              this.opts.getSignal(),
            ).catch(() => {});
          }
        }
      },
    };
    this.typing.set(userId, session);

    const pulse = async () => {
      if (abort.signal.aborted) return;
      const latestCreds = this.opts.getCredentials();
      const latestToken = this.opts.contextTokens.get(userId);
      if (!latestCreds || !latestToken) return;
      try {
        const cached = this.tickets.get(userId);
        let ticket =
          cached && cached.token === latestToken ? cached.ticket : undefined;
        if (!ticket) {
          ticket = await fetchTypingTicket(
            latestCreds,
            userId,
            latestToken,
            this.opts.fetchImpl,
            abort.signal,
          );
          if (abort.signal.aborted || !ticket) return;
          this.tickets.set(userId, { token: latestToken, ticket });
        }
        session.ticket = ticket;
        if (abort.signal.aborted) return;
        await sendTypingStatus(
          latestCreds,
          userId,
          ticket,
          1,
          this.opts.fetchImpl,
          abort.signal,
        );
      } catch {
        // Typing indicators are best-effort; aborted calls exit quietly.
      }
    };

    void pulse();
    const timer = setInterval(() => void pulse(), TYPING_INTERVAL_MS);
    timer.unref?.();
    const autoStop = setTimeout(() => session.stop(true), TYPING_MAX_MS);
    autoStop.unref?.();
  }

  stopTyping(userId: string, sendCancel = true): void {
    const session = this.typing.get(userId);
    if (session) session.stop(sendCancel);
  }

  stopAllTyping(): void {
    for (const session of [...this.typing.values()]) session.stop(false);
    this.typing.clear();
  }

  enqueue(
    payload: WeixinReplyPayload,
    options: { keepTyping?: boolean } = {},
  ): void {
    const { userId } = payload;
    let cancelTicket: string | undefined;
    if (!options.keepTyping) {
      cancelTicket = this.typing.get(userId)?.ticket;
      // Abort any in-flight status=1 typing pulse BEFORE sending the reply
      // so a slow pulse can never land after sendmessage.
      this.stopTyping(userId, false);
    }
    const prev = this.queues.get(userId) ?? Promise.resolve();
    const next = prev
      .catch(() => {})
      .then(async () => {
        await this.deliver(payload);
        if (!options.keepTyping && cancelTicket && !this.typing.has(userId)) {
          const creds = this.opts.getCredentials();
          if (creds) {
            await sendTypingStatus(
              creds,
              userId,
              cancelTicket,
              2,
              this.opts.fetchImpl,
              this.opts.getSignal(),
            ).catch(() => {});
          }
        }
      })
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
