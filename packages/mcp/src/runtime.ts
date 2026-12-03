/**
 * Process-wide runtime shared by every tool call (requirements R5.8,
 * R11.3-R11.5): one core Scheduler, one bounded cache, per-call deadlines and
 * the `scan_path` busy flag.
 */
import { Scheduler, isCacheable, type Cache, type Runtime } from "@link-necromancer/core";
import { ToolError } from "./errors.js";
import type { ToolName } from "./tools/schemas.js";

export const MAX_CACHE_ENTRIES = 5000;

/** Deadline per tool call (R11.4). */
export const DEADLINES_MS: Readonly<Record<ToolName, number>> = Object.freeze({
  check_link: 60_000,
  seance: 60_000,
  resurrect_link: 90_000,
  scan_path: 300_000,
});

/**
 * A core `Cache` kept in insertion order with at most `max` entries; the
 * oldest entry is evicted first. TTLs are the ones core passes.
 */
export class BoundedCache implements Cache {
  private readonly store = new Map<string, { value: unknown; expiresAt: number }>();

  constructor(
    private readonly max: number = MAX_CACHE_ENTRIES,
    private readonly now: () => number = Date.now,
  ) {}

  get size(): number {
    return this.store.size;
  }

  async get<T>(key: string): Promise<T | undefined> {
    const entry = this.store.get(key);
    if (entry === undefined) return undefined;
    if (this.now() > entry.expiresAt) {
      this.store.delete(key);
      return undefined;
    }
    return entry.value as T;
  }

  async set<T>(key: string, value: T, ttlMs: number): Promise<void> {
    if (value === undefined || !isCacheable(value)) return;
    this.store.delete(key);
    this.store.set(key, { value, expiresAt: this.now() + ttlMs });
    while (this.store.size > this.max) {
      const oldest = this.store.keys().next();
      if (oldest.done === true) break;
      this.store.delete(oldest.value);
    }
  }

  async has(key: string): Promise<boolean> {
    return (await this.get(key)) !== undefined;
  }
}

export interface SharedRuntime {
  readonly scheduler: Scheduler;
  readonly cache: BoundedCache;
  /** The core Runtime for one call: the shared scheduler and cache, and the call's signal. */
  forCall(signal: AbortSignal): Runtime & { scheduler: Scheduler; cache: BoundedCache; signal: AbortSignal };
}

/** One Scheduler with core defaults (16 global, 2 per host) and one cache for the process. */
export function createSharedRuntime(): SharedRuntime {
  const scheduler = new Scheduler();
  const cache = new BoundedCache();
  return {
    scheduler,
    cache,
    forCall: (signal) => ({ scheduler, cache, signal }),
  };
}

/** Thrown when the client cancelled the request; the server sends no result. */
export class CancelledError extends Error {
  constructor() {
    super("request cancelled");
    this.name = "CancelledError";
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/**
 * Runs `work` with a signal that aborts when the request is cancelled or
 * after `ms`. The returned promise settles on time even when `work` ignores
 * the signal: the deadline rejects with ToolError('TIMEOUT') and a
 * cancellation with CancelledError.
 */
export function runWithDeadline<T>(
  ms: number,
  requestSignal: AbortSignal | undefined,
  work: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  if (requestSignal?.aborted === true) return Promise.reject(new CancelledError());
  const controller = new AbortController();
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const finish = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      requestSignal?.removeEventListener("abort", onCancel);
      fn();
    };
    const timer = setTimeout(() => {
      const err = new ToolError("TIMEOUT", `the call did not finish within ${Math.round(ms / 1000)} s`);
      controller.abort(err);
      finish(() => reject(err));
    }, ms);
    const onCancel = (): void => {
      const err = new CancelledError();
      controller.abort(err);
      finish(() => reject(err));
    };
    requestSignal?.addEventListener("abort", onCancel, { once: true });
    let promise: Promise<T>;
    try {
      promise = work(controller.signal);
    } catch (err) {
      finish(() => reject(err));
      return;
    }
    promise.then(
      (value) => finish(() => resolve(value)),
      (err: unknown) => finish(() => reject(err)),
    );
  });
}

/** At most one holder at a time; a second caller gets ToolError('BUSY'). */
export class Busy {
  private active = false;

  get held(): boolean {
    return this.active;
  }

  async run<T>(work: () => Promise<T>): Promise<T> {
    if (this.active) throw new ToolError("BUSY", "another scan_path call is running; try again when it finishes");
    this.active = true;
    try {
      return await work();
    } finally {
      this.active = false;
    }
  }
}
