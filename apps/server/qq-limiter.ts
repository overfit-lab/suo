export interface QqLimits {
  passiveWindowMs: number;
  c2cPassive: number;
  sendPerSecond: number;
}

/** 单聊被动回复有效期 60 分钟，每条入站消息最多回复 4 次。 */
const defaultQqLimits: QqLimits = {
  passiveWindowMs: 60 * 60 * 1000,
  c2cPassive: 4,
  sendPerSecond: 100,
};

interface QqSendPlan {
  allowed: boolean;
  passive: boolean;
  waitMs: number;
  reason?: string;
}

interface PassivePlan {
  key: string;
  expiresAt: number;
}

interface QqPlanInput {
  msgId?: string;
  allowActive?: boolean;
  receivedAt?: number;
}

interface PassiveQuota {
  count: number;
  expiresAt: number;
}

export class QqRateLimiter {
  readonly limits: QqLimits;
  private now: () => number;
  private passive = new Map<string, PassiveQuota>();
  private passivePlans = new WeakMap<QqSendPlan, PassivePlan>();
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
    this.prunePassive(now);
    const passiveKey = input.msgId
      ? `${openid}\0${input.msgId}`
      : undefined;
    let passive = false;
    let reason: string | undefined;
    let expiresAt: number | undefined;
    if (passiveKey && input.receivedAt !== undefined) {
      expiresAt = input.receivedAt + this.limits.passiveWindowMs;
      if (now > expiresAt) {
        reason = "被动回复窗口已过期";
      } else {
        const quota = this.passive.get(passiveKey);
        if ((quota?.count ?? 0) >= this.limits.c2cPassive) {
          reason = "已达到被动回复上限";
        } else {
          passive = true;
        }
      }
    } else {
      reason = input.msgId ? "被动回复窗口已过期" : "当前不支持主动消息";
    }
    if (!passive || !passiveKey || expiresAt === undefined) {
      if (!input.allowActive) {
        return { allowed: false, passive: false, waitMs, reason };
      }
      return { allowed: true, passive: false, waitMs };
    }
    const result: QqSendPlan = { allowed: true, passive: true, waitMs };
    this.passivePlans.set(result, { key: passiveKey, expiresAt });
    return result;
  }

  commit(plan: QqSendPlan, openid: string, now = this.now()) {
    if (!plan.allowed) return;
    this.sends.push(now);
    if (!plan.passive) return;
    const passive = this.passivePlans.get(plan);
    if (!passive) return;
    const quota = this.passive.get(passive.key);
    const count = quota && quota.expiresAt >= now ? quota.count : 0;
    this.passive.set(passive.key, {
      count: count + 1,
      expiresAt: passive.expiresAt,
    });
  }

  private prunePassive(now: number) {
    for (const [key, quota] of this.passive) {
      if (quota.expiresAt < now) this.passive.delete(key);
    }
  }
}
