/**
 * URL normalizer.
 *
 * `normalizeUrl(raw)` reduces URL variants to a single canonical form:
 *   - scheme and host lowercased
 *   - default ports stripped (80 for http, 443 for https)
 *   - over-encoded safe characters decoded (percent-encoding normalised per RFC 3986)
 *   - IDN hostnames converted to ACE via node:url domainToASCII
 *   - fragment stripped
 *
 * `extractFragment(raw)` returns the fragment identifier (without `#`),
 * or undefined when no fragment is present.
 */

import { toACE } from "./idn.js";

// Characters that are always safe unencoded in a URI path/query (RFC 3986 unreserved)
// plus the sub-delimiters, colon, @, /, and ? which are allowed unencoded in
// path and query contexts.  We decode percent-encoded sequences whose decoded
// byte is in this set.
const UNRESERVED = /^[A-Za-z0-9\-._~]$/;

/**
 * Decode a single percent-encoded triplet if the decoded character is an
 * RFC 3986 unreserved character (safe to represent decoded).
 * Otherwise return the triplet with uppercase hex digits (canonical form).
 */
function normalizeEncodedTriplet(match: string): string {
  const hex = match.slice(1); // strip leading %
  const code = parseInt(hex, 16);
  const char = String.fromCharCode(code);
  if (UNRESERVED.test(char)) {
    return char;
  }
  // Uppercase the hex digits (canonical per RFC 3986 §6.2.2.1)
  return "%" + hex.toUpperCase();
}

/**
 * Normalise percent-encoding in a path/query/userinfo component:
 *   - Decode over-encoded unreserved characters.
 *   - Uppercase remaining hex digits.
 */
function normalizePctEncoding(segment: string): string {
  return segment.replace(/%[0-9a-fA-F]{2}/g, normalizeEncodedTriplet);
}

/**
 * Return the canonical URL string for `raw`.
 *
 * Throws if `raw` is not a parseable URL (delegates to `new URL()`).
 */
export function normalizeUrl(raw: string): string {
  const u = new URL(raw);

  // 1. Scheme is already lowercased by the URL parser.
  // 2. Host is already lowercased by the URL parser.
  // 3. Convert IDN hostname to ACE.
  //    u.hostname gives the decoded/Unicode form; replace with ACE.
  const aceHost = toACE(u.hostname);

  // 4. Strip default ports.
  let port = u.port; // empty string when default; explicit otherwise
  if (
    (u.protocol === "http:" && port === "80") ||
    (u.protocol === "https:" && port === "443")
  ) {
    port = "";
  }

  // 5. Normalise percent-encoding in path and search.
  const path = normalizePctEncoding(u.pathname);
  const search = u.search ? normalizePctEncoding(u.search) : "";

  // 6. Reconstruct — deliberately omit the fragment.
  const portStr = port ? `:${port}` : "";
  return `${u.protocol}//${aceHost}${portStr}${path}${search}`;
}

/**
 * Return the fragment identifier (without `#`) from `raw`, or `undefined`
 * when the URL has no `#` character.
 *
 * Note: `new URL()` sets `hash` to `""` both for URLs without a fragment and
 * for URLs with an empty fragment (`#`).  We distinguish these by checking
 * whether the raw string contains a `#`.
 */
export function extractFragment(raw: string): string | undefined {
  const hashIndex = raw.indexOf("#");
  if (hashIndex === -1) return undefined;
  // Everything after the first `#` is the fragment (may be empty string).
  return raw.slice(hashIndex + 1);
}
