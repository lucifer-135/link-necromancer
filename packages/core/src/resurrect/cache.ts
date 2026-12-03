/**
 * Lookup cache shared across the findings of one scan (see `ResurrectCache`).
 */

import type { ResurrectCache } from "./types.js";

/** An empty cache; pass one to every `resurrect()` call of a scan. */
export function createResurrectCache(): ResurrectCache {
  return { sitemapPages: new Map(), repoRenames: new Map(), repoTrees: new Map() };
}

/**
 * Returns the cached promise for `key`, or starts `load` and caches its
 * promise before it settles. A rejection stays cached, so a failed lookup is
 * not repeated.
 */
export function cachedLookup<T>(map: Map<string, Promise<T>>, key: string, load: () => Promise<T>): Promise<T> {
  let pending = map.get(key);
  if (!pending) {
    pending = load();
    map.set(key, pending);
  }
  return pending;
}
