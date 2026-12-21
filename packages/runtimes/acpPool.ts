import type { Request, Runtimes } from "./index.ts";
import { AcpSession, type AcpOpenOptions } from "./acpSession.ts";

export class AcpPool {
  private readonly sessions = new Map<string, AcpSession>();
  private readonly opening = new Map<string, Promise<AcpSession>>();
  private readonly runtime: Runtimes;

  constructor(runtime: Runtimes) {
    this.runtime = runtime;
  }

  async acquire(
    opts: AcpOpenOptions,
    fingerprint: string,
    tools?: Request["tools"],
  ) {
    const key = opts.persistentKey;
    if (key) {
      const pending = this.opening.get(key);
      if (pending) await pending.catch(() => {});
      const existing = this.sessions.get(key);
      if (existing) {
        if (existing.alive && existing.fingerprint === fingerprint)
          return existing;
        existing.close();
      }
    }
    const openPromise = AcpSession.open(
      this.runtime,
      opts,
      fingerprint,
      false,
      () => {
        if (key && this.sessions.get(key) === session)
          this.sessions.delete(key);
      },
      tools,
    );
    if (key) this.opening.set(key, openPromise);
    let session: AcpSession;
    try {
      session = await openPromise;
    } finally {
      if (key && this.opening.get(key) === openPromise)
        this.opening.delete(key);
    }
    if (key && session.alive) {
      const stale = this.sessions.get(key);
      if (stale && stale !== session) stale.close();
      this.sessions.set(key, session);
    }
    return session;
  }

  closeDirectory(directory: string) {
    this.sessions.get(directory)?.close();
  }

  closeAll() {
    for (const session of [...this.sessions.values()]) session.close();
  }
}
