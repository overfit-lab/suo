import { setTimeout as delay } from "node:timers/promises";
import type { ChannelStatus } from "../contracts/index.ts";
import type { ConfigurableChannelRuntime } from "../contracts/channels.ts";
import type { QqUnauthorizedOpenid } from "../contracts/qq.ts";
import {
  QQ_CONVERSATION,
  acceptQqMessage,
  nextQqSequence,
  prepareQqReply,
  type QqDelivery,
  type QqReply,
} from "./messages.ts";
import { pendingApproval } from "./approvals.ts";
import { readQqConfig, saveQqConfig } from "./config.ts";
import {
  QQ_DELIVERY_KIND,
  buildQqOutgoing,
  completeQqDelivery,
  ensureQqDelivery,
  loadQqDeliveryPlan,
  markQqDeliveryError,
  markQqDeliveryProgress,
  type QqDeliveryPart,
} from "./outbox.ts";
import { QqRateLimiter, type QqLimits } from "./limiter.ts";
import { createSdkTransport } from "./sdk.ts";
import type {
  QqHost,
  QqIncoming,
  QqStoredConfig,
  QqTransport,
  QqTransportFactory,
  QqTransportStatus,
} from "./types.ts";

interface QqLogger {
  info(message: string): void;
  error(message: string): void;
}

interface QqChannelOptions {
  transportFactory?: QqTransportFactory;
  fetchImpl?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  logger?: QqLogger;
  limits?: Partial<QqLimits>;
  sendAttempts?: number;
}

type ChunkSend =
  | { ok: true; refMsgIdx?: string }
  | { ok: false; kind: "stopped" | "skipped" | "failed"; reason: string };

const errorText = (error: unknown) =>
  error instanceof Error ? error.message : String(error);
const MAX_UNAUTHORIZED = 20;

export class QqChannel implements ConfigurableChannelRuntime<ChannelStatus, unknown> {
  readonly id = "qq";
  private core: QqHost;
  private s: QqHost["s"];
  private transportFactory: QqTransportFactory;
  private fetchImpl?: typeof fetch;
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
  private outboundByUser = new Map<string, Promise<void>>();
  private queued = new Set<string>();
  private unauthorized = new Map<string, number>();

  constructor(core: QqHost, options: QqChannelOptions = {}) {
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
    this.fetchImpl = options.fetchImpl;
    this.limiter = new QqRateLimiter({
      now: this.now,
      limits: options.limits,
      store: this.s,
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

  private emitStatus() {
    this.s.emit("channel.qq", QQ_CONVERSATION, "qq");
  }

  async start() {
    if (this.running) return;
    this.stopping = false;
    if (this.transport) {
      const old = this.transport;
      this.transport = undefined;
      try {
        await old.stop();
      } catch (error) {
        this.log.error("[qq] 停止旧连接失败：" + errorText(error));
      }
    }
    const config = this.config();
    if (!config.enabled) {
      this.connected = false;
      this.lastError = undefined;
      this.emitStatus();
      return;
    }
    if (!config.appId || !config.appSecret) {
      this.connected = false;
      this.lastError = "请填写 AppID 和 AppSecret";
      this.emitStatus();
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
          this.emitStatus();
        },
      });
      this.retryDelay = 1000;
      this.lastError = undefined;
      this.emitStatus();
      if (!this.connected) this.recoverOutbox();
    } catch (error) {
      if (this.transport === transport) {
        this.transport = undefined;
        this.running = false;
        this.connected = false;
        this.lastError = errorText(error);
        this.log.error("[qq] 启动失败：" + this.lastError);
        this.emitStatus();
        try {
          await transport.stop();
        } catch (stopError) {
          this.log.error("[qq] 清理失败连接异常：" + errorText(stopError));
        }
        this.scheduleRetry();
      }
    }
  }

  async stop() {
    this.stopping = true;
    this.clearRetry();
    this.detach();
    await Promise.allSettled([...this.outboundByUser.values()]);
    this.outboundByUser.clear();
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
    this.emitStatus();
  }

  private handleStatus(status: QqTransportStatus, detail?: string) {
    if (status === "connected") {
      const wasConnected = this.connected;
      this.connected = true;
      this.lastError = undefined;
      this.retryDelay = 1000;
      this.emitStatus();
      if (!wasConnected) this.recoverOutbox();
      return;
    }
    this.connected = false;
    if (detail) this.lastError = detail;
    this.emitStatus();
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
    clearTimeout(this.retryTimer);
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
    this.emitStatus();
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
    const attachments = message.attachments ?? [];
    if (!message.msgId || (!text && !attachments.length)) return;
    try {
      const query = await acceptQqMessage(
        this.core,
        config,
        {
          openid,
          text,
          ...(attachments.length ? { attachments } : {}),
          msgId: message.msgId,
          refMsgIdx: message.refMsgIdx,
          receivedAt: message.receivedAt || this.now(),
        },
        this.now(),
        { fetchImpl: this.fetchImpl },
      );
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
    if (this.stopping || !this.config().enabled) return;
    if (
      type === "approval.created" ||
      (type === "message.done" && conversationId === QQ_CONVERSATION)
    )
      this.enqueue({ type, ref });
  }

  private recoverOutbox() {
    if (!this.running || this.stopping) return;
    const rows = this.s.all(QQ_DELIVERY_KIND).sort(
      (left, right) => left.created - right.created,
    );
    for (const row of rows) {
      if (row.status !== "pending" && row.status !== "failed") continue;
      const delivery = row.delivery as QqDelivery | undefined;
      if (!delivery?.type || !delivery.ref) continue;
      if (this.s.get("qq_sent_" + delivery.ref)) continue;
      this.enqueue(delivery);
    }
  }

  private enqueue(delivery: QqDelivery) {
    if (this.stopping) return;
    if (this.s.get("qq_sent_" + delivery.ref)) return;
    const reply = prepareQqReply(this.s, delivery, this.config(), this.now());
    if (!reply) return;
    // Always persist to durable outbox even while temporarily reconnecting.
    const id = ensureQqDelivery(this.s, delivery);
    if (this.s.get(id)?.status === "sent") return;
    if (!this.running || !this.transport) return;
    if (this.queued.has(id)) return;
    this.queued.add(id);
    const laneKey = reply.openid || "__default__";
    const prior = this.outboundByUser.get(laneKey) ?? Promise.resolve();
    const next = prior
      .then(() => this.deliver(id))
      .catch((error) => {
        this.lastError = errorText(error);
        this.log.error("[qq] 回复发送失败：" + this.lastError);
        const row = this.s.get(id);
        if (row?.kind === QQ_DELIVERY_KIND && row.status !== "sent")
          this.s.patch(id, { status: "failed", error: this.lastError });
      })
      .finally(() => {
        this.queued.delete(id);
        if (this.outboundByUser.get(laneKey) === next)
          this.outboundByUser.delete(laneKey);
      });
    this.outboundByUser.set(laneKey, next);
  }

  private async deliver(id: string) {
    const row = this.s.get(id);
    if (!row || row.kind !== QQ_DELIVERY_KIND) return;
    const delivery = row.delivery as QqDelivery;
    if (row.status === "sent" || this.s.get("qq_sent_" + delivery.ref)) return;
    if (this.stopping || !this.transport) return;
    const reply = prepareQqReply(this.s, delivery, this.config(), this.now());
    if (!reply) {
      this.s.patch(id, { status: "skipped", error: "回复已失效或账号已移除" });
      return;
    }
    const plan = loadQqDeliveryPlan(this.s, id, row, reply, delivery);
    if (!plan) return;
    const { parts } = plan;
    let nextChunk = Number(row.nextChunk || 0);
    for (let index = nextChunk; index < parts.length; index++) {
      const receipt = await this.sendPart(reply, delivery, parts[index]);
      if (!receipt.ok) {
        if (receipt.kind === "stopped") return;
        if (receipt.kind === "failed") {
          this.lastError = receipt.reason;
          this.log.error(`[qq] 消息未送达 · ${delivery.ref}：${receipt.reason}`);
        }
        markQqDeliveryError(this.s, id, receipt.kind, index, receipt.reason);
        return;
      }
      nextChunk = index + 1;
      markQqDeliveryProgress(this.s, id, nextChunk, receipt.refMsgIdx);
    }
    if (nextChunk < parts.length) return;
    completeQqDelivery(this.s, id, delivery, reply, nextChunk);
  }

  private async sendPart(
    reply: QqReply,
    delivery: QqDelivery,
    part: QqDeliveryPart,
  ): Promise<ChunkSend> {
    for (let guard = 0; guard < 120; guard++) {
      const transport = this.transport;
      if (this.stopping || !transport)
        return { ok: false, kind: "stopped", reason: "连接已停止" };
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
        const reason = plan.reason || "超出频控";
        this.log.error(`[qq] 消息未送达 · ${delivery.ref}：${reason}`);
        return { ok: false, kind: "skipped", reason };
      }
      if (plan.waitMs > 0) {
        await this.sleep(Math.min(plan.waitMs, 1000));
        continue;
      }
      const seq = nextQqSequence(this.s, reply);
      const outgoing = buildQqOutgoing(reply, part, plan.passive, seq);
      let lastError: unknown;
      for (let attempt = 0; attempt < this.sendAttempts; attempt++) {
        if (this.stopping || this.transport !== transport)
          return { ok: false, kind: "stopped", reason: "连接已停止" };
        if (!this.config().allowedUsers.includes(reply.openid))
          return { ok: false, kind: "skipped", reason: "账号已移除" };
        if (
          delivery.type === "approval.created" &&
          !pendingApproval(this.s.get(delivery.ref), this.now())
        )
          return { ok: false, kind: "skipped", reason: "申请已失效" };
        try {
          const index = await transport.send(outgoing);
          try {
            this.limiter.commit(plan, reply.openid, this.now());
          } catch (error) {
            this.log.error("[qq] 频控状态保存失败：" + errorText(error));
          }
          return { ok: true, refMsgIdx: index || undefined };
        } catch (error) {
          lastError = error;
          this.log.error(
            `[qq] 发送失败 ${attempt + 1}/${this.sendAttempts}：${errorText(error)}`,
          );
          if (attempt < this.sendAttempts - 1)
            await this.sleep(250 * 2 ** attempt);
        }
      }
      return { ok: false, kind: "failed", reason: errorText(lastError) };
    }
    return { ok: false, kind: "failed", reason: "等待发送额度超时" };
  }
}
