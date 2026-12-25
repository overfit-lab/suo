import type { Request, Runtimes } from "./index.ts";
import type { Controls } from "./options.ts";
import { AcpSession, type AcpOpenOptions } from "./acpSession.ts";

const MAX_POOL_SIZE = 8;

export interface AcpLease {
  session: AcpSession;
  release: () => void;
}

export class AcpPool {
  private readonly sessions = new Map<string, AcpSession>();
  private readonly leased = new Set<string>();
  private readonly queues = new Map<string, Array<() => void>>();
  private readonly runtime: Runtimes;

  constructor(runtime: Runtimes) {
    this.runtime = runtime;
  }

  private async lock(key: string, signal: AbortSignal) {
    while (this.leased.has(key)) {
      signal.throwIfAborted();
      await new Promise<void>((resolve, reject) => {
        const waiters = this.queues.get(key) ?? [];
        const onAbort = () => {
          const list = this.queues.get(key);
          if (list) {
            const idx = list.indexOf(wake);
            if (idx >= 0) list.splice(idx, 1);
            if (!list.length) this.queues.delete(key);
          }
          reject(signal.reason);
        };
        const wake = () => {
          signal.removeEventListener("abort", onAbort);
          resolve();
        };
        waiters.push(wake);
        this.queues.set(key, waiters);
        signal.addEventListener("abort", onAbort, { once: true });
      });
    }
    signal.throwIfAborted();
    this.leased.add(key);
  }

  private unlock(key: string) {
    this.leased.delete(key);
    const waiters = this.queues.get(key);
    if (!waiters?.length) return;
    const next = waiters.shift();
    if (!waiters.length) this.queues.delete(key);
    next?.();
  }

  private touch(key: string, session: AcpSession) {
    this.sessions.delete(key);
    this.sessions.set(key, session);
    if (this.sessions.size <= MAX_POOL_SIZE) return;
    for (const [candidateKey, candidate] of this.sessions) {
      if (this.sessions.size <= MAX_POOL_SIZE) break;
      if (candidateKey === key || this.leased.has(candidateKey)) continue;
      this.sessions.delete(candidateKey);
      candidate.close();
    }
  }

  async acquire(
    opts: AcpOpenOptions,
    fingerprint: string,
    tools?: Request["tools"],
  ): Promise<AcpLease> {
    const key = opts.persistentKey;
    if (!key) {
      const session = await AcpSession.open(
        this.runtime,
        opts,
        fingerprint,
        false,
        () => {},
        tools,
      );
      return { session, release: () => session.close() };
    }
    await this.lock(key, opts.signal);
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      this.unlock(key);
    };
    try {
      const existing = this.sessions.get(key);
      if (existing?.alive && existing.fingerprint === fingerprint) {
        this.touch(key, existing);
        return { session: existing, release };
      }
      if (existing) {
        this.sessions.delete(key);
        existing.close();
      }
      let session: AcpSession | undefined;
      session = await AcpSession.open(
        this.runtime,
        opts,
        fingerprint,
        false,
        () => {
          if (this.sessions.get(key) === session) this.sessions.delete(key);
        },
        tools,
      );
      if (session.alive) this.touch(key, session);
      return { session, release };
    } catch (error) {
      release();
      throw error;
    }
  }

  cachedControls(backend: string, model?: string): Controls | undefined {
    for (const session of this.sessions.values()) {
      if (!session.alive || session.backend !== backend) continue;
      const controls = session.initialControls;
      if (
        !model ||
        !controls.model ||
        controls.model.currentValue === model
      )
        return controls;
    }
    return undefined;
  }

  closeDirectory(directory: string) {
    this.sessions.get(directory)?.close();
  }

  closeAll() {
    for (const session of [...this.sessions.values()]) session.close();
  }
}
