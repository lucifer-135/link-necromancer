/**
 * Per-repository URL sample (R11.4). The order depends only on a hash of the
 * slug and URL, so it is repeatable and does not depend on what a link says.
 */

import { createHash } from "node:crypto";

export const MAX_URLS_PER_REPO = 100;

/** The fixed sentence that the published file uses for this rule. */
export const SAMPLING_RULE = "lowest SHA-256 of repo and URL";

function key(slug: string, url: string): string {
  return createHash("sha256").update(`${slug}\n${url}`, "utf8").digest("hex");
}

/** At most `max` unique URLs, by ascending `sha256(`${slug}\n${url}`)`. */
export function sampleUrls(slug: string, urls: readonly string[], max = MAX_URLS_PER_REPO): string[] {
  if (!Number.isInteger(max) || max < 0) throw new RangeError("max must be a non-negative integer");
  const keyed = [...new Set(urls)].map((url) => ({ url, key: key(slug, url) }));
  keyed.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return keyed.slice(0, max).map((k) => k.url);
}
