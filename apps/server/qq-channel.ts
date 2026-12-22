import { setTimeout as delay } from "node:timers/promises";
import type { Suo } from "../../packages/core/index.ts";
import type { ChannelStatus } from "../../packages/contracts/index.ts";
import type { QqUnauthorizedOpenid } from "../../packages/contracts/qq.ts";
import {
  QQ_CONVERSATION,
  acceptQqMessage,
  nextQqSequence,
  prepareQqReply,
  type QqDelivery,
  type QqReply,
} from "./qq-messages.ts";
import { pendingApproval } from "./qq-approvals.ts";
import { readQqConfig, saveQqConfig } from "./qq-config.ts";
import { QQ_TEXT_LIMIT } from "./qq-chunk.ts";
import { planQqMessage } from "./qq-markdown.ts";
import { QqRateLimiter, type QqLimits } from "./qq-limiter.ts";
import { createSdkTransport } from "./qq-sdk.ts";
import type {
  QqFormat,
  QqIncoming,
  QqOutgoing,
  QqStoredConfig,
  QqTransport,
  QqTransportFactory,
  QqTransportStatus,
} from "./qq-types.ts";

interface QqLogger {
  info(message: string): void;
  error(message: string): void;
}

interface QqChannelOptions {
  transportFactory?: QqTransportFactory;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  logger?: QqLogger;
  limits?: Partial<QqLimits>;
  sendAttempts?: number;
}

const errorText = (error: unknown) =>
  error instanceof Error ? error.message : String(error);
const MAX_UNAUTHORIZED = 20;

export class QqChannel {
  private core: Suo;
  private s: Suo["s"];
  private transportFactory: QqTransportFactory;
  private now: () => number;
  private sleep: (ms: number) => Promise<void>;
  private log: QqLogger;
  private limiter: QqRateLimiter;
  private sendAttempts: number;
  private transport?: QqTransport;
  private running = false;
  private connected = false;
  private stopping = false;
  private lastError?: string;
  private retryTimer?: NodeJS.Timeout;
  private retryDelay = 1000;
  private listener?: (event: any) => void;
  private outbound: Promise<void> = Promise.resolve();
  private unauthorized = new Map<string, number>();

  constructor(core: Suo, options: QqChannelOptions = {}) {
    this.core = core;
    this.s = core.s;
    this.now = options.now ?? (() => Date.now());
    this.sleep = options.sleep ?? ((ms) => delay(ms));
    this.log = options.logger ?? {
      info: (message) => console.info(message),
      error: (message) => console.error(message),
    };
    this.transportFactory =
      options.transportFactory ?? ((config) => createSdkTransport(config));
    this.limiter = new QqRateLimiter({
      now: this.now,
      limits: options.limits,
    });
    this.sendAttempts = Math.max(1, options.sendAttempts ?? 2);
  }

  config(): QqStoredConfig {
    return readQqConfig(this.s, this.core.runtime.credentials);
  }

  status(): ChannelStatus {
    const config = this.config();
    return {
      enabled: config.enabled,
      configured: !!(config.appId && config.appSecret),
      running: this.running,
      connected: this.connected,
      appId: config.appId,
      sandbox: config.sandbox,
      allowedUsers: config.allowedUsers,
      allowedUsersSource: config.allowedUsersSource,
      unauthorizedOpenids: this.unauthorizedList(),
      secretSource: config.secretSource,
      ...(this.lastError ? { lastError: this.lastError } : {}),
    };
  }

  async configure(input: unknown) {
    const before = this.config();
    const after = saveQqConfig(this.s, this.core.runtime.credentials, input);
    const changedBot =
      before.appId !== after.appId || before.sandbox !== after.sandbox;
    if (changedBot) this.unauthorized.clear();
    for (const id of after.allowedUsers) this.unauthorized.delete(id);
    if (
      changedBot ||
      before.enabled !== after.enabled ||
      before.appSecret !== after.appSecret ||
      (after.enabled && !this.connected)
    )
      await this.restart();
    return this.status();
  }

  async restart() {
    await this.stop();
    await this.start();
  }

  async start() {
    if (this.running) return;
    this.stopping = false;
    if (this.transport) {
      const old = this.transport;
      this.transport = undefined;
      try {
        await old.stop();
      } catch {}
    }
    const config = this.config();
    if (!config.enabled) {
      this.connected = false;
      this.lastError = undefined;
      return;
    }
    if (!config.appId || !config.appSecret) {
      this.connected = false;
      this.lastError = "请填写 AppID 和 AppSecret";
      return;
    }
    this.attach();
    const transport = this.transportFactory(config);
    this.transport = transport;
    this.running = true;
    try {
      await transport.start({
        message: (message) => {
          if (this.transport === transport) this.receive(message);
        },
        status: (status, detail) => {
          if (this.transport === transport) this.handleStatus(status, detail);
        },
        error: (error) => {
          if (this.transport !== transport) return;
          this.lastError = errorText(error);
          this.log.error("[qq] 网关错误：" + this.lastError);
        },
      });
      this.retryDelay = 1000;
      this.lastError = undefined;
    } catch (error) {
      if (this.transport === transport) {
        this.transport = undefined;
        this.running = false;
        this.connected = false;
        this.lastError = errorText(error);
        this.log.error("[qq] 启动失败：" + this.lastError);
        try {
          await transport.stop();
        } catch {}
        this.scheduleRetry();
      }
    }
  }

  async stop() {
    this.stopping = true;
    this.clearRetry();
    this.detach();
    await this.outbound.catch(() => {});
    const transport = this.transport;
    this.transport = undefined;
    this.running = false;
    this.connected = false;
    if (transport) {
      try {
        await transport.stop();
      } catch (error) {
        this.log.error("[qq] 停止失败：" + errorText(error));
      }
    }
  }

  private handleStatus(status: QqTransportStatus, detail?: string) {
    if (status === "connected") {
      this.connected = true;
      this.lastError = undefined;
      this.retryDelay = 1000;
      return;
    }
    this.connected = false;
    if (detail) this.lastError = detail;
    if (status === "closed" && !this.stopping) {
      this.running = false;
      this.log.error("[qq] 连接已关闭，准备重连");
      this.scheduleRetry();
    }
  }

  private scheduleRetry() {
    if (this.retryTimer || this.stopping || !this.config().enabled) return;
    const wait = this.retryDelay;
    this.retryDelay = Math.min(30000, this.retryDelay * 2);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined;
      if (!this.stopping) void this.start();
    }, wait);
    this.retryTimer.unref?.();
  }

  private clearRetry() {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
  }

  private attach() {
    if (this.listener) return;
    const listener = (event: any) => this.handleStoreEvent(event);
    this.listener = listener;
    this.s.events.on("event", listener);
  }

  private detach() {
    const listener = this.listener;
    if (!listener) return;
    this.s.events.off("event", listener);
    this.listener = undefined;
  }

  private recordUnauthorized(openid: string) {
    this.unauthorized.delete(openid);
    this.unauthorized.set(openid, this.now());
    while (this.unauthorized.size > MAX_UNAUTHORIZED)
      this.unauthorized.delete(this.unauthorized.keys().next().value!);
  }

  private unauthorizedList(): QqUnauthorizedOpenid[] {
    return [...this.unauthorized.entries()]
      .map(([openid, receivedAt]) => ({ openid, receivedAt }))
      .sort((left, right) => right.receivedAt - left.receivedAt);
  }

  private async receive(message: QqIncoming) {
    if (this.stopping || !this.running) return;
    const openid = message.openid.trim();
    if (!openid) return;
    const config = this.config();
    if (!config.allowedUsers.includes(openid)) {
      this.recordUnauthorized(openid);
      this.log.info(`[qq] 已丢弃未授权的单聊消息，openid：${openid}`);
      return;
    }
    const text = message.text.trim();
    if (!message.msgId || !text) return;
    try {
      const query = await acceptQqMessage(this.core, config, {
        openid,
        text,
        msgId: message.msgId,
        refMsgIdx: message.refMsgIdx,
        receivedAt: message.receivedAt || this.now(),
      });
      if (query) this.enqueue(query);
    } catch (error) {
      this.log.error("[qq] 消息接入失败：" + errorText(error));
    }
  }

  private handleStoreEvent({
    type,
    ref,
    conversationId,
  }: {
    type: string;
    ref: string;
    conversationId: string;
  }) {
    if (!this.running || this.stopping) return;
    if (
      type === "approval.created" ||
      (type === "message.done" && conversationId === QQ_CONVERSATION)
    )
      this.enqueue({ type, ref });
  }

  private enqueue(delivery: QqDelivery) {
    this.outbound = this.outbound
      .then(() => this.deliver(delivery))
      .catch((error) =>
        this.log.error("[qq] 回复发送失败：" + errorText(error)),
      );
  }

  private async deliver(delivery: QqDelivery) {
    const key = "qq_sent_" + delivery.ref;
    if (!this.transport || this.s.get(key)) return;
    const reply = prepareQqReply(this.s, delivery, this.config(), this.now());
    if (!reply) return;
    const plan = planQqMessage(reply.text, {
      format: delivery.type === "message.done" ? "markdown" : "text",
      limit: QQ_TEXT_LIMIT,
    });
    const approval =
      delivery.type === "approval.created"
        ? this.s.get(delivery.ref)
        : undefined;
    let refMsgIdx: string | undefined;
    let sent = 0;
    for (const chunk of plan.chunks) {
      const receipt = await this.sendChunk(reply, delivery, chunk, plan.format);
      if (!receipt) break;
      refMsgIdx = receipt.refMsgIdx;
      sent++;
    }
    if (!sent) return;
      this.s.put(
        "qqSent",
        {
          conversationId: QQ_CONVERSATION,
        delivery,
        replyTo: reply.messageId,
        chunks: sent,
        ...(approval && {
          refMsgIdx,
          approvalHash: approval.hash,
          approvalRevision: approval.revision,
        }),
        partial: sent < plan.chunks.length,
      },
      key,
    );
  }

  private async sendChunk(
    reply: QqReply,
    delivery: QqDelivery,
    text: string,
    format: QqFormat,
  ) {
    for (let guard = 0; guard < 120; guard++) {
      const transport = this.transport;
      if (this.stopping || !transport) return false;
      const now = this.now();
      const plan = this.limiter.plan(
        reply.openid,
        {
          msgId: reply.msgId,
          allowActive:
            delivery.type === "approval.created" || reply.taskReport,
          receivedAt: Number(reply.receivedAt) || 0,
        },
        now,
      );
      if (!plan.allowed) {
        this.log.error(
          `[qq] 跳过发送：${plan.reason || "超出频控"} · ${delivery.ref}`,
        );
        return false;
      }
      if (plan.waitMs > 0) {
        await this.sleep(Math.min(plan.waitMs, 1000));
        continue;
      }
      const seq = nextQqSequence(this.s, reply);
      this.limiter.commit(plan, reply.openid, now);
      const outgoing: QqOutgoing = {
        openid: reply.openid,
        text,
        format,
        msgId: plan.passive ? reply.msgId : undefined,
        msgSeq: seq,
        passive: plan.passive,
      };
      let lastError: unknown;
      for (let attempt = 0; attempt < this.sendAttempts; attempt++) {
        if (
          this.stopping ||
          this.transport !== transport ||
          !this.config().allowedUsers.includes(reply.openid) ||
          (delivery.type === "approval.created" &&
            !pendingApproval(this.s.get(delivery.ref), this.now()))
        )
          return false;
        try {
          const index = await transport.send(outgoing);
          return { refMsgIdx: index || undefined };
        } catch (error) {
          lastError = error;
          this.log.error(
            `[qq] 发送失败 ${attempt + 1}/${this.sendAttempts}：${errorText(error)}`,
          );
          if (attempt < this.sendAttempts - 1)
            await this.sleep(250 * 2 ** attempt);
        }
      }
      this.log.error(
        `[qq] 消息未送达 · ${delivery.ref}：${errorText(lastError)}`,
      );
      return false;
    }
    return false;
  }
}
