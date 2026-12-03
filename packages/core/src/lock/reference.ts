/**
 * The `links.lock` drift reference a scan uses (core change C7).
 *
 * It only answers lookups by canonical URL. Scans never iterate over it, so
 * a URL that is only in the lock is never fetched (R6.6). Browser-safe.
 */

import type { LockReference } from "../runtime.js";
import type { LockFile } from "./types.js";

/** A read-only lookup into a parsed lock; `null` (no lock file) answers nothing. */
export function createLockReference(lock: LockFile | null): LockReference {
  const links = lock?.links;
  return {
    get(canonicalUrl: string) {
      return links?.get(canonicalUrl);
    },
  };
}
