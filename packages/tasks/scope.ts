import { err } from "../shared/primitives.ts";

/**
 * Deterministic LIFO resource disposal scope bound to an AbortController.
 * Disposing aborts the signal and runs every registered cleanup in reverse order.
 */
export class RunScope {
  readonly controller = new AbortController();
  private disposers: Array<() => void> = [];
  private disposed = false;

  get signal(): AbortSignal {
    return this.controller.signal;
  }

  get isDisposed(): boolean {
    return this.disposed;
  }

  abort(reason?: unknown): void {
    if (!this.controller.signal.aborted) this.controller.abort(reason);
  }

  onDispose(fn: () => void): () => void {
    if (this.disposed) {
      try {
        fn();
      } catch (error) {
        console.error(err(error));
      }
      return () => {};
    }
    this.disposers.push(fn);
    return () => {
      const index = this.disposers.lastIndexOf(fn);
      if (index !== -1) this.disposers.splice(index, 1);
    };
  }

  dispose(reason?: unknown): void {
    if (this.disposed) return;
    this.disposed = true;
    if (!this.controller.signal.aborted) this.controller.abort(reason);
    const pending = this.disposers;
    this.disposers = [];
    for (let i = pending.length - 1; i >= 0; i--) {
      try {
        pending[i]();
      } catch (error) {
        console.error(err(error));
      }
    }
  }
}
