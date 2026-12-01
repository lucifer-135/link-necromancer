/**
 * Scheduler — global and per-host concurrency control.
 *
 * `Scheduler.run(host, fn)` wraps a single network attempt:
 *   - Acquires a global semaphore permit (default 16).
 *   - Acquires a per-host semaphore permit (default 2, keyed by eTLD+1).
 *   - For `host = 'web.archive.org'`: delegates to the process-wide
 *     WaybackSlot instead of the per-host semaphore so the 1-concurrent /
 *     2 s gap / 429-backoff policy is enforced.
 *   - Calls `fn()`.
 *   - Releases both permits when `fn` settles.
 *
 * Backoff sleeps for retries happen OUTSIDE the permit; the caller's retry
 * loop calls `run()` fresh for each attempt.
 */

import { Semaphore } from "./semaphore.js";
import { getWaybackSlot, WaybackSlot } from "./wayback-slot.js";

export { WaybackSlot };
export { getWaybackSlot };
export { resetWaybackSlotForTesting } from "./wayback-slot.js";

const WAYBACK_HOST = "web.archive.org";

export interface SchedulerOptions {
  globalConcurrency?: number;  // default 16
  perHostConcurrency?: number; // default 2
}

export class Scheduler {
  private globalSemaphore: Semaphore;
  private hostSemaphores: Map<string, Semaphore>;
  private perHostConcurrency: number;

  constructor(options?: SchedulerOptions) {
    this.globalSemaphore = new Semaphore(options?.globalConcurrency ?? 16);
    this.hostSemaphores = new Map();
    this.perHostConcurrency = options?.perHostConcurrency ?? 2;
  }

  /**
   * Wraps exactly one network attempt.
   *
   * @param host  The eTLD+1 for ordinary hosts; `'web.archive.org'` for Wayback.
   * @param fn    The network function to call under the acquired permits.
   */
  async run<T>(host: string, fn: () => Promise<T>): Promise<T> {
    if (host === WAYBACK_HOST) {
      // Wayback traffic goes through the global semaphore AND the
      // process-wide WaybackSlot (which has its own 1-permit semaphore
      // plus the 2-second gap enforcement).
      await this.globalSemaphore.acquire();
      try {
        return await getWaybackSlot().run(fn);
      } finally {
        this.globalSemaphore.release();
      }
    }

    // Ordinary host: acquire global + per-host permits.
    const hostSemaphore = this.getOrCreateHostSemaphore(host);

    await this.globalSemaphore.acquire();
    try {
      await hostSemaphore.acquire();
      try {
        return await fn();
      } finally {
        hostSemaphore.release();
      }
    } finally {
      this.globalSemaphore.release();
    }
  }

  private getOrCreateHostSemaphore(host: string): Semaphore {
    let sem = this.hostSemaphores.get(host);
    if (!sem) {
      sem = new Semaphore(this.perHostConcurrency);
      this.hostSemaphores.set(host, sem);
    }
    return sem;
  }
}
