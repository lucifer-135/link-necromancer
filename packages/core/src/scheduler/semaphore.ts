/**
 * Counting semaphore implemented with a Promise queue.
 *
 * `acquire()` waits for a permit; `release()` returns a permit.
 * Waiters are resolved in FIFO order.
 */
export class Semaphore {
  private permits: number;
  private queue: Array<() => void> = [];

  constructor(permits: number) {
    if (permits < 1) {
      throw new RangeError(`Semaphore permits must be >= 1, got ${permits}`);
    }
    this.permits = permits;
  }

  /**
   * Acquire a permit. If none are available, waits until one is released.
   */
  acquire(): Promise<void> {
    if (this.permits > 0) {
      this.permits--;
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      this.queue.push(resolve);
    });
  }

  /**
   * Release a permit. If waiters are queued, the first one is immediately
   * granted the permit (without going through the microtask queue again).
   */
  release(): void {
    const next = this.queue.shift();
    if (next !== undefined) {
      // Hand the permit directly to the next waiter — permits stays at 0.
      next();
    } else {
      this.permits++;
    }
  }
}
