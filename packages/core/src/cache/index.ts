/**
 * Cache interface and implementations.
 *
 * Keys and TTLs (see design "Cache Interface and Implementations"):
 *   http:<canonicalUrl>                       24 h
 *   cdx:<canonicalUrl>?<serialised options>   7 days
 *   rdap:<etld1>                              7 days
 *   dns-ns:<etld1>                            7 days
 */

export interface Cache {
  get<T>(key: string): Promise<T | undefined>;
  set<T>(key: string, value: T, ttlMs: number): Promise<void>;
  has(key: string): Promise<boolean>;
}

export { CACHE_TTL_MS, cacheKeys, isCacheable } from "./keys.js";
export { InMemoryCache } from "./memory.js";
export { DiskCache, DEFAULT_DISK_CACHE_DIR } from "./disk.js";
export type { DiskCacheFs, DiskCacheOptions } from "./disk.js";
