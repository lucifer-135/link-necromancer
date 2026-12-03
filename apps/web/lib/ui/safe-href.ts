/**
 * The only way a URL becomes an `href`. Returns a string only for a parsed
 * `http:` or `https:` URL, and null for any URL of a vampire finding or the
 * final host of a hostile redirect; components then render text plus "Copy".
 */

import type { Verdict } from "@link-necromancer/core/pure";

export interface SafeHrefOptions {
  verdict?: Verdict;
  /** True when the URL is (or is on) the final host of a hostile redirect. */
  hostile?: boolean;
}

export const MAX_HREF_CHARS = 2048;

export function safeHref(url: string, options: SafeHrefOptions = {}): string | null {
  if (options.verdict === "vampire" || options.hostile === true) return null;
  if (url.length > MAX_HREF_CHARS) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  return parsed.href;
}
