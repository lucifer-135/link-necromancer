/**
 * Reserved host names (RFC 2606 / RFC 6761) that are never resolved or
 * fetched. Browser-safe: no Node built-ins.
 */

/**
 * Returns `true` when the hostname is a reserved name that must never be
 * resolved or connected to:
 *   - `localhost` and `*.localhost`
 *   - `*.test`, `*.invalid`
 *   - `example.<tld>` and every subdomain of it (`www.example.com`,
 *     `docs.example.org`, ...)
 * A trailing dot is ignored and case does not matter.
 */
export function isReservedName(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/\.$/, "");
  if (h === "localhost") return true;
  if (h.endsWith(".localhost")) return true;
  if (h.endsWith(".test")) return true;
  if (h.endsWith(".invalid")) return true;
  // example.<tld>, with or without subdomains: example.com, www.example.com, ...
  return /(?:^|\.)example\.[a-z]{2,}$/.test(h);
}
