/**
 * Cache key builders, TTLs, and the cacheability rule shared by every
 * Cache implementation.
 */

import type { CdxQueryOptions } from "../ports/wayback.js";

const DAY_MS = 86_400_000;

/** TTLs from the design's cache-key table. */
export const CACHE_TTL_MS = {
  /** HTTP check results: 24 hours. */
  http: DAY_MS,
  /** CDX query results: 7 days. */
  cdx: 7 * DAY_MS,
  /** RDAP registration records: 7 days. */
  rdap: 7 * DAY_MS,
  /** NS records: 7 days. */
  dnsNs: 7 * DAY_MS,
} as const;

/**
 * Serialises CDX query options deterministically: keys sorted, undefined
 * fields dropped, Dates as ISO 8601, statusFilter sorted numerically.
 */
function serialiseCdxOptions(options: CdxQueryOptions): string {
  const params: Array<[string, string]> = [];
  if (options.after !== undefined) params.push(["after", options.after.toISOString()]);
  if (options.before !== undefined) params.push(["before", options.before.toISOString()]);
  if (options.limit !== undefined) params.push(["limit", String(options.limit)]);
  if (options.nearDate !== undefined) params.push(["nearDate", options.nearDate.toISOString()]);
  if (options.sort !== undefined) params.push(["sort", options.sort]);
  if (options.statusFilter !== undefined) {
    const sorted = [...options.statusFilter].sort((a, b) => a - b);
    params.push(["statusFilter", sorted.join(",")]);
  }
  if (options.windowDays !== undefined) params.push(["windowDays", String(options.windowDays)]);
  return params.map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("&");
}

/** Builders for the cache keys in the design's cache-key table. */
export const cacheKeys = {
  http: (canonicalUrl: string): string => `http:${canonicalUrl}`,
  cdx: (canonicalUrl: string, options: CdxQueryOptions): string =>
    `cdx:${canonicalUrl}?${serialiseCdxOptions(options)}`,
  rdap: (etld1: string): string => `rdap:${etld1}`,
  dnsNs: (etld1: string): string => `dns-ns:${etld1}`,
};

/**
 * RDAP and DNS results tagged `status: 'error'` are transient and are never
 * cached. Everything else is cacheable.
 */
export function isCacheable(value: unknown): boolean {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    return (value as { status?: unknown }).status !== "error";
  }
  return true;
}
