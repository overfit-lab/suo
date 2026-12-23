import type { Store } from "../../packages/storage/index.ts";

export interface QqLimits {
  passiveWindowMs: number;
  c2cPassive: number;
  sendPerSecond: number;
  /** 单关系主动消息每分钟上限。 */
  activePerMinutePerUser?: number;
  /** 每个用户每天主动消息上限。 */
  activePerDayPerUser?: number;
}

/** 单聊被动回复有效期 60 分钟，每条入站消息最多回复 4 次。 */
const defaultQqLimits: Required<QqLimits> = {
  passiveWindowMs: 60 * 60 * 1000,
  c2cPassive: 4,
  sendPerSecond: 100,
  activePerMinutePerUser: 20,
  activePerDayPerUser: 1000,
};

const LIMITER_KIND = "qqLimiter";
const LIMITER_ID = "qqLimiter";
const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;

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

interface ActiveQuota {
  minute: number[];
  dayKey: number;
  dayCount: number;
}

export class QqRateLimiter {
  readonly limits: Required<QqLimits>;
  private now: () => number;
  private store?: Store;
  private passive = new Map<string, PassiveQuota>();
  private passivePlans = new WeakMap<QqSendPlan, PassivePlan>();
  private active = new Map<string, ActiveQuota>();
  private sends: number[] = [];

  constructor(
    options: {
      now?: () => number;
      limits?: Partial<QqLimits>;
      store?: Store;
    } = {},
  ) {
    this.now = options.now ?? (() => Date.now());
    this.store = options.store;
    this.limits = { ...defaultQqLimits, ...options.limits };
    this.#load();
  }

  #load() {
    const row = this.store?.get(LIMITER_ID);
    if (!row || row.kind !== LIMITER_KIND) return;
    if (Array.isArray(row.sends))
      this.sends = row.sends.filter(
        (value: unknown): value is number =>
          typeof value === "number" && Number.isFinite(value),
      );
    if (row.passive && typeof row.passive === "object") {
      for (const [key, value] of Object.entries(
        row.passive as Record<string, unknown>,
      )) {
        if (!value || typeof value !== "object") continue;
        const count = Number((value as PassiveQuota).count);
        const expiresAt = Number((value as PassiveQuota).expiresAt);
        if (Number.isFinite(count) && Number.isFinite(expiresAt))
          this.passive.set(key, { count, expiresAt });
      }
    }
    if (row.active && typeof row.active === "object") {
      for (const [key, value] of Object.entries(
        row.active as Record<string, unknown>,
      )) {
        if (!value || typeof value !== "object") continue;
        const saved = value as ActiveQuota;
        this.active.set(key, {
          minute: Array.isArray(saved.minute)
            ? saved.minute.filter(
                (at): at is number =>
                  typeof at === "number" && Number.isFinite(at),
              )
            : [],
          dayKey: Number.isFinite(Number(saved.dayKey))
            ? Number(saved.dayKey)
            : 0,
          dayCount: Number.isFinite(Number(saved.dayCount))
            ? Number(saved.dayCount)
            : 0,
        });
      }
    }
  }

  #persist() {
    if (!this.store) return;
    this.store.put(
      LIMITER_KIND,
      {
        sends: this.sends,
        passive: Object.fromEntries(this.passive),
        active: Object.fromEntries(this.active),
      },
      LIMITER_ID,
    );
  }

  #activeQuota(openid: string, now: number) {
    const existing = this.active.get(openid);
    const minute = (existing?.minute ?? []).filter(
      (at) => now - at < MINUTE_MS,
    );
    const dayKey = Math.floor(now / DAY_MS);
    const dayCount =
      existing && existing.dayKey === dayKey ? existing.dayCount : 0;
    return { minute, dayKey, dayCount };
  }

  plan(openid: string, input: QqPlanInput, now = this.now()): QqSendPlan {
    this.sends = this.sends.filter((at) => now - at < 1000);
    const waitMs =
      this.sends.length >= this.limits.sendPerSecond
        ? Math.max(0, this.sends[0] + 1000 - now)
        : 0;
    this.prunePassive(now);
    const passiveKey = input.msgId ? `${openid}\0${input.msgId}` : undefined;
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
      const quota = this.#activeQuota(openid, now);
      if (quota.minute.length >= this.limits.activePerMinutePerUser)
        return {
          allowed: false,
          passive: false,
          waitMs,
          reason: "已达到主动消息每分钟上限",
        };
      if (quota.dayCount >= this.limits.activePerDayPerUser)
        return {
          allowed: false,
          passive: false,
          waitMs,
          reason: "已达到主动消息每日上限",
        };
      return { allowed: true, passive: false, waitMs };
    }
    const result: QqSendPlan = { allowed: true, passive: true, waitMs };
    this.passivePlans.set(result, { key: passiveKey, expiresAt });
    return result;
  }

  commit(plan: QqSendPlan, openid: string, now = this.now()) {
    if (!plan.allowed) return;
    this.sends = this.sends.filter((at) => now - at < 1000);
    this.sends.push(now);
    if (plan.passive) {
      const passive = this.passivePlans.get(plan);
      if (passive) {
        const quota = this.passive.get(passive.key);
        const count = quota && quota.expiresAt >= now ? quota.count : 0;
        this.passive.set(passive.key, {
          count: count + 1,
          expiresAt: passive.expiresAt,
        });
      }
    } else {
      const quota = this.#activeQuota(openid, now);
      quota.minute.push(now);
      quota.dayCount++;
      this.active.set(openid, quota);
    }
    this.#persist();
  }

  private prunePassive(now: number) {
    for (const [key, quota] of this.passive) {
      if (quota.expiresAt < now) this.passive.delete(key);
    }
  }
}
