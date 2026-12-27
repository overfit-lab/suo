import { setTimeout as delay } from "node:timers/promises";
import type { ConfigurableChannelRuntime } from "../contracts/channels.ts";
import type {
  WeixinChannelStatus,
  WeixinUnauthorizedUser,
} from "../contracts/weixin.ts";
import {
  getUpdates,
  MSG_TYPE_USER,
  STALE_TOKEN_ERRCODE,
  type WeixinCredentials,
} from "./ilink.ts";
import { WeixinLoginController } from "./login.ts";
import {
  acceptWeixinMessage,
  resolveWeixinEventReply,
  WEIXIN_CONVERSATION,
  type WeixinHost,
} from "./messages.ts";
import { WeixinOutbound } from "./outbound.ts";
import {
  clearWeixinCredentials,
  loadWeixinContextTokens,
  loadWeixinCursor,
  readWeixinConfig,
  saveWeixinConfig,
  saveWeixinContextTokens,
  saveWeixinCredentials,
  saveWeixinCursor,
  WeixinRecentTexts,
} from "./state.ts";

const MAX_UNAUTHORIZED = 20;
const MIN_EMPTY_POLL_MS = 1_000;
const STALE_TOKEN_PAUSE_MS = 60 * 60_000;
const STALE_TOKEN_RECHECK_MS = 5_000;

interface WeixinLogger {
  info(message: string): void;
  error(message: string): void;
}

export interface WeixinChannelOptions {
  fetchImpl?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  logger?: WeixinLogger;
  renderQr?: (content: string) => Promise<string>;
}

const errorText = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

async function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return;
  try {
    await delay(ms, undefined, { signal });
  } catch {
    // Aborted sleep resolves cleanly.
  }
}

export class WeixinChannel
  implements ConfigurableChannelRuntime<WeixinChannelStatus, unknown>
{
  readonly id = "weixin";
  private core: WeixinHost;
  private s: WeixinHost["s"];
  private fetchImpl?: typeof fetch;
  private now: () => number;
  private sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  private log: WeixinLogger;
  private login: WeixinLoginController;
  private outbound: WeixinOutbound;

  private running = false;
  private connected = false;
  private tokenStale = false;
  private lastError?: string;
  private pollAbort?: AbortController;
  private pollTask?: Promise<void>;
  private listener?: (event: {
    type?: string;
    conversationId?: string;
    ref?: string;
  }) => void;

  private contextTokens: Map<string, string>;
  private recentTexts: WeixinRecentTexts;
  private unauthorized = new Map<string, number>();
  private sentEvents = new Set<string>();

  constructor(core: WeixinHost, options: WeixinChannelOptions = {}) {
    this.core = core;
    this.s = core.s;
    this.fetchImpl = options.fetchImpl;
    this.now = options.now ?? (() => Date.now());
    this.sleep = options.sleep ?? defaultSleep;
    this.log = options.logger ?? {
      info: (msg) => console.info(msg),
      error: (msg) => console.error(msg),
    };
    this.contextTokens = loadWeixinContextTokens(this.s);
    this.recentTexts = new WeixinRecentTexts(this.s);
    this.outbound = new WeixinOutbound({
      store: this.s,
      contextTokens: this.contextTokens,
      recentTexts: this.recentTexts,
      getCredentials: () => this.config().credentials,
      getSignal: () => this.pollAbort?.signal,
      fetchImpl: this.fetchImpl,
      onError: (msg) => {
        this.lastError = msg;
        this.log.error("[weixin] 发送失败：" + msg);
        this.emitStatus();
      },
    });
    this.login = new WeixinLoginController({
      fetchImpl: this.fetchImpl,
      sleep: this.sleep,
      renderQr: options.renderQr,
      onChange: (next) => {
        if (next.state === "error" && next.error) this.lastError = next.error;
        else if (next.state === "waiting") this.lastError = undefined;
        this.emitStatus();
      },
      onConfirmed: async (creds) => {
        saveWeixinCredentials(this.s, this.core.runtime.credentials, creds);
        this.tokenStale = false;
        this.lastError = undefined;
        this.emitStatus();
        await this.start();
      },
    });
  }

  config() {
    return readWeixinConfig(this.s, this.core.runtime.credentials);
  }

  private unauthorizedList(): WeixinUnauthorizedUser[] {
    return [...this.unauthorized.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([userId, lastSeen]) => ({ userId, lastSeen }));
  }

  private emitStatus() {
    try {
      this.s.emit("channel.weixin", WEIXIN_CONVERSATION, "weixin");
    } catch {
      // Store may already be closed during shutdown.
    }
  }

  status(): WeixinChannelStatus {
    const cfg = this.config();
    return {
      enabled: cfg.enabled,
      configured: !!cfg.credentials?.botToken,
      running: this.running,
      connected: this.connected,
      botId: cfg.credentials?.botId || undefined,
      userId: cfg.credentials?.userId || undefined,
      baseUrl: cfg.credentials?.baseUrl || undefined,
      tokenStale: this.tokenStale || undefined,
      allowedUsers: cfg.allowedUsers,
      unauthorizedUsers: this.unauthorizedList(),
      login: this.login.status(),
      ...(this.lastError ? { lastError: this.lastError } : {}),
    };
  }

  async configure(input: unknown): Promise<WeixinChannelStatus> {
    const before = this.config();
    const after = saveWeixinConfig(this.s, this.core.runtime.credentials, input);
    for (const id of after.allowedUsers) this.unauthorized.delete(id);
    if (before.enabled !== after.enabled || (after.enabled && !this.running)) {
      await this.stop();
      if (after.enabled) await this.start();
    } else {
      this.emitStatus();
    }
    return this.status();
  }

  async startLogin(): Promise<WeixinChannelStatus> {
    await this.login.start();
    return this.status();
  }

  cancelLogin(): WeixinChannelStatus {
    this.login.cancel();
    return this.status();
  }

  async logout(): Promise<WeixinChannelStatus> {
    this.login.reset();
    await this.stop();
    clearWeixinCredentials(this.s, this.core.runtime.credentials);
    this.contextTokens.clear();
    this.unauthorized.clear();
    this.tokenStale = false;
    this.lastError = undefined;
    this.emitStatus();
    return this.status();
  }

  async start(): Promise<void> {
    if (this.running) return;
    const cfg = this.config();
    if (!cfg.enabled || !cfg.credentials?.botToken) {
      this.connected = false;
      this.emitStatus();
      return;
    }
    this.running = true;
    this.tokenStale = false;
    this.lastError = undefined;
    const abort = new AbortController();
    this.pollAbort = abort;
    this.attachEvents();
    this.emitStatus();
    this.pollTask = this.runPollLoop(abort).finally(() => {
      if (this.pollAbort === abort) {
        this.running = false;
        this.connected = false;
        this.pollAbort = undefined;
        this.pollTask = undefined;
        this.emitStatus();
      }
    });
  }

  async stop(): Promise<void> {
    this.login.reset();
    this.detachEvents();
    const abort = this.pollAbort;
    const task = this.pollTask;
    this.pollAbort = undefined;
    this.pollTask = undefined;
    this.running = false;
    this.connected = false;
    abort?.abort();
    if (task) await task.catch(() => {});
    await this.outbound.drain();
    this.emitStatus();
  }

  private async runPollLoop(abort: AbortController): Promise<void> {
    let cursor = loadWeixinCursor(this.s);
    let backoffMs = 1_000;

    while (this.running && !abort.signal.aborted) {
      const cfg = this.config();
      const creds = cfg.credentials;
      if (!cfg.enabled || !creds?.botToken) break;

      const startedAt = this.now();
      try {
        const resp = await getUpdates(
          creds,
          cursor,
          this.fetchImpl,
          abort.signal,
        );
        if (abort.signal.aborted) break;

        if (
          resp.errcode === STALE_TOKEN_ERRCODE ||
          resp.ret === STALE_TOKEN_ERRCODE
        ) {
          this.tokenStale = true;
          this.connected = false;
          this.lastError = "微信登录已失效，请重新扫码登录";
          this.emitStatus();
          const pauseUntil = this.now() + STALE_TOKEN_PAUSE_MS;
          while (
            this.running &&
            !abort.signal.aborted &&
            this.now() < pauseUntil &&
            this.config().credentials?.botToken === creds.botToken
          ) {
            await this.sleep(STALE_TOKEN_RECHECK_MS, abort.signal);
          }
          continue;
        }

        const errcode = resp.errcode ?? 0;
        if (errcode !== 0) {
          this.connected = false;
          this.lastError = `微信轮询异常 (${errcode}${resp.errmsg ? `: ${resp.errmsg}` : ""})`;
          this.emitStatus();
          await this.sleep(backoffMs, abort.signal);
          backoffMs = Math.min(30_000, backoffMs * 2);
          continue;
        }

        backoffMs = 1_000;
        if (!this.connected || this.tokenStale || this.lastError) {
          this.connected = true;
          this.tokenStale = false;
          this.lastError = undefined;
          this.emitStatus();
        }

        if (resp.get_updates_buf) {
          cursor = resp.get_updates_buf;
          saveWeixinCursor(this.s, cursor);
        }

        const msgs = resp.msgs ?? [];
        if (msgs.length === 0 && this.now() - startedAt < MIN_EMPTY_POLL_MS) {
          await this.sleep(MIN_EMPTY_POLL_MS, abort.signal);
        }

        for (const msg of msgs) {
          if (msg.message_type !== MSG_TYPE_USER) continue;
          await this.handleInbound(creds, cfg.allowedUsers, msg, abort.signal);
        }
      } catch (error) {
        if (abort.signal.aborted) break;
        this.connected = false;
        this.lastError = errorText(error);
        this.log.error("[weixin] 轮询失败：" + this.lastError);
        this.emitStatus();
        await this.sleep(backoffMs, abort.signal);
        backoffMs = Math.min(30_000, backoffMs * 2);
      }
    }
  }

  private async handleInbound(
    creds: WeixinCredentials,
    allowedUsers: string[],
    msg: Parameters<typeof acceptWeixinMessage>[2],
    signal: AbortSignal,
  ): Promise<void> {
    const userId = String(msg.from_user_id ?? "").trim();
    if (!userId) return;

    if (msg.context_token) {
      this.contextTokens.set(userId, msg.context_token);
      saveWeixinContextTokens(this.s, this.contextTokens);
    }

    if (allowedUsers.length > 0 && !allowedUsers.includes(userId)) {
      this.recordUnauthorized(userId);
      return;
    }

    const result = await acceptWeixinMessage(
      this.core,
      creds.botId,
      msg,
      this.recentTexts,
      { fetchImpl: this.fetchImpl, signal },
    );
    if (result.duplicate) return;

    if (result.directReply) {
      this.outbound.enqueue({
        userId,
        text: result.directReply,
        files: [],
      });
      return;
    }

    if (result.submittedMessageId) {
      this.outbound.startTyping(userId);
    }
  }

  private recordUnauthorized(userId: string) {
    this.unauthorized.set(userId, this.now());
    while (this.unauthorized.size > MAX_UNAUTHORIZED) {
      const oldest = [...this.unauthorized.entries()].sort(
        (a, b) => a[1] - b[1],
      )[0];
      if (!oldest) break;
      this.unauthorized.delete(oldest[0]);
    }
    this.emitStatus();
  }

  private attachEvents() {
    this.detachEvents();
    this.listener = (event) => {
      if (event.conversationId !== WEIXIN_CONVERSATION || !event.ref) return;
      if (event.type !== "message.done" && event.type !== "approval.created") {
        return;
      }
      const key = `${event.type}:${event.ref}`;
      if (this.sentEvents.has(key)) return;
      const payload = resolveWeixinEventReply(this.s, event.type, event.ref);
      if (!payload) return;
      this.sentEvents.add(key);
      if (this.sentEvents.size > 500) {
        const first = this.sentEvents.values().next().value;
        if (first) this.sentEvents.delete(first);
      }
      this.outbound.enqueue(payload);
    };
    this.s.events.on("event", this.listener);
  }

  private detachEvents() {
    if (this.listener) {
      this.s.events.off("event", this.listener);
      this.listener = undefined;
    }
  }
}
