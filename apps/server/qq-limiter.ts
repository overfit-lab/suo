export interface QqLimits {
  passiveWindowMs: number;
  passiveTtlMs: number;
  c2cPassive: number;
  sendPerSecond: number;
}

const defaultQqLimits: QqLimits = {
  passiveWindowMs: 60 * 60 * 1000,
  passiveTtlMs: 5 * 60 * 1000,
  c2cPassive: 4,
  sendPerSecond: 100,
};

interface QqSendPlan {
  allowed: boolean;
  passive: boolean;
  waitMs: number;
  reason?: string;
}

interface QqPlanInput {
  msgId?: string;
  allowActive?: boolean;
  receivedAt?: number;
}

export class QqRateLimiter {
  readonly limits: QqLimits;
  private now: () => number;
  private passive = new Map<string, number[]>();
  private sends: number[] = [];

  constructor(
    options: { now?: () => number; limits?: Partial<QqLimits> } = {},
  ) {
    this.now = options.now ?? (() => Date.now());
    this.limits = { ...defaultQqLimits, ...options.limits };
  }

  plan(openid: string, input: QqPlanInput, now = this.now()): QqSendPlan {
    this.sends = this.sends.filter((at) => now - at < 1000);
    const waitMs =
      this.sends.length >= this.limits.sendPerSecond
        ? Math.max(0, this.sends[0] + 1000 - now)
        : 0;
    const fresh =
      !!input.msgId &&
      input.receivedAt !== undefined &&
      now - input.receivedAt <= this.limits.passiveTtlMs;
    if (!fresh && !input.allowActive) {
      return {
        allowed: false,
        passive: false,
        waitMs,
        reason: input.msgId ? "被动回复窗口已过期" : "当前不支持主动消息",
      };
    }
    const recent = (this.passive.get(openid) || []).filter(
      (at) => now - at < this.limits.passiveWindowMs,
    );
    this.passive.set(openid, recent);
    if (recent.length >= this.limits.c2cPassive) {
      return {
        allowed: false,
        passive: false,
        waitMs,
        reason: "已达到被动回复上限",
      };
    }
    return { allowed: true, passive: fresh, waitMs };
  }

  commit(plan: QqSendPlan, openid: string, now = this.now()) {
    if (!plan.allowed) return;
    this.sends.push(now);
    const recent = (this.passive.get(openid) || []).filter(
      (at) => now - at < this.limits.passiveWindowMs,
    );
    recent.push(now);
    this.passive.set(openid, recent);
  }
}
