/**
 * InMemoryCache — Map-backed cache scoped to a single scan run.
 * Create one per run and drop it when the run completes.
 */

import type { Cache } from "./index.js";
import { isCacheable } from "./keys.js";

export class InMemoryCache implements Cache {
  private store = new Map<string, { value: unknown; expiresAt: number }>();

  async get<T>(key: string): Promise<T | undefined> {
    const entry = this.store.get(key);
    if (!entry) return undefined;
    if (Date.now() > entry.expiresAt) {
      this.store.delete(key);
      return undefined;
    }
    return entry.value as T;
  }

  async set<T>(key: string, value: T, ttlMs: number): Promise<void> {
    if (!isCacheable(value)) return;
    this.store.set(key, { value, expiresAt: Date.now() + ttlMs });
  }

  async has(key: string): Promise<boolean> {
    return (await this.get(key)) !== undefined;
  }
}
