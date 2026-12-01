/**
 * WaybackSlot — process-wide singleton for Wayback Machine politeness.
 *
 * Rules enforced:
 *   - At most 1 concurrent connection to web.archive.org.
 *   - At least 2 s gap between consecutive requests.
 *   - Exponential backoff on RateLimitedError: starts at 2 s, doubles on
 *     each retry, capped at 30 s. Backoff sleeps are outside the permit so
 *     other work can proceed during the wait.
 */

import { Semaphore } from "./semaphore.js";
import { RateLimitedError } from "../ports/wayback.js";

const MIN_GAP_MS = 2_000;
const INITIAL_BACKOFF_MS = 2_000;
const MAX_BACKOFF_MS = 30_000;

export class WaybackSlot {
  private semaphore: Semaphore;
  private lastRequestAt: number;

  constructor() {
    this.semaphore = new Semaphore(1);
    this.lastRequestAt = 0;
  }

  /**
   * Run `fn` through the slot: acquire the 1-permit semaphore, enforce the
   * minimum gap since the previous request, call `fn()`, then release.
   *
   * On `RateLimitedError`, releases the permit, waits out the exponential
   * backoff sleep (outside the permit), then retries. Non-`RateLimitedError`
   * errors propagate immediately without retry.
   */
  async run<T>(fn: () => Promise<T>): Promise<T> {
    let backoffMs = INITIAL_BACKOFF_MS;

    while (true) {
      await this.semaphore.acquire();

      // Enforce minimum gap from the last request (inside the permit).
      const elapsed = Date.now() - this.lastRequestAt;
      if (elapsed < MIN_GAP_MS) {
        await sleep(MIN_GAP_MS - elapsed);
      }

      this.lastRequestAt = Date.now();

      let result: T;
      let rateLimited = false;
      let rateLimitRetryAfterMs = 0;

      try {
        result = await fn();
      } catch (err) {
        this.semaphore.release();
        if (err instanceof RateLimitedError) {
          rateLimited = true;
          rateLimitRetryAfterMs = err.retryAfter * 1000;
        } else {
          throw err;
        }
      }

      if (!rateLimited) {
        this.semaphore.release();
        return result!;
      }

      // Backoff sleep is outside the permit.
      const waitMs = Math.min(
        Math.max(backoffMs, rateLimitRetryAfterMs),
        MAX_BACKOFF_MS,
      );
      await sleep(waitMs);
      backoffMs = Math.min(backoffMs * 2, MAX_BACKOFF_MS);
      // Loop to retry.
    }
  }
}

// ── Module-level singleton ────────────────────────────────────────────────────

let _singleton: WaybackSlot = new WaybackSlot();

/**
 * The process-wide WaybackSlot singleton.
 * All Scheduler instances share this reference so the gap is enforced
 * globally even when multiple Schedulers exist.
 */
export function getWaybackSlot(): WaybackSlot {
  return _singleton;
}

/**
 * Resets the singleton for test isolation.
 * Only exported for use in tests — not part of the public API.
 */
export function resetWaybackSlotForTesting(): void {
  _singleton = new WaybackSlot();
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
