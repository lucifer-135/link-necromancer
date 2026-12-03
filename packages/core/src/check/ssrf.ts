/**
 * SSRF guard and guardedFetch.
 *
 * `checkIp(ip)` returns true when the IP is safe (public routable),
 * false when it falls in any blocked range.
 *
 * `guardedFetch` is the **single entry point** for all outbound HTTP in
 * packages/core.  It:
 *   - Rejects non-http/https schemes.
 *   - Rejects reserved hostnames (localhost, example.*, *.test, *.invalid,
 *     *.localhost).
 *   - Skips DNS for IP-literal hostnames and runs `checkIp` directly.
 *   - Resolves DNS for hostname-based URLs and filters every resolved address
 *     through `checkIp`.
 *   - Follows up to `maxHops` (default 10) redirects, re-running the guard
 *     on each Location URL before connecting, and discards each hop's body.
 *     With `followRedirects: false` it returns the first 3xx unfollowed.
 *   - Returns the final `HttpResponse`, the redirect chain and `finalUrl`.
 *   - Throws `SsrfError` with a `code` naming the reason for a refusal.
 */

import { BlockList, isIPv4, isIPv6 } from "node:net";
import { bareHostname, icannRegistrableDomain } from "../domain.js";
import type { HttpRequestOptions, HttpResponse } from "../ports/http.js";
import type { Ports } from "../ports/index.js";

// ── Minimal Scheduler interface (Task 7 will provide the real class) ──────────

/** Minimal scheduler interface required by guardedFetch. */
export interface SchedulerLike {
  run<T>(host: string, fn: () => Promise<T>): Promise<T>;
}

// ── Build the BlockList ───────────────────────────────────────────────────────

/**
 * Build a `node:net` `BlockList` covering every blocked IP range.
 *
 * BlockList.addSubnet handles both IPv4 and IPv6 (including ::ffff: prefix
 * forms for IPv4-mapped IPv6 addresses) correctly.
 */
function buildBlockList(): BlockList {
  const bl = new BlockList();

  // ── IPv4 blocked ranges ──────────────────────────────────────────────────

  // Private
  bl.addSubnet("10.0.0.0", 8, "ipv4");
  bl.addSubnet("172.16.0.0", 12, "ipv4");
  bl.addSubnet("192.168.0.0", 16, "ipv4");
  // Loopback
  bl.addSubnet("127.0.0.0", 8, "ipv4");
  // Link-local (includes 169.254.169.254)
  bl.addSubnet("169.254.0.0", 16, "ipv4");
  // CGNAT
  bl.addSubnet("100.64.0.0", 10, "ipv4");
  // Multicast
  bl.addSubnet("224.0.0.0", 4, "ipv4");
  // This-network
  bl.addSubnet("0.0.0.0", 8, "ipv4");
  // Reserved/experimental (RFC 1112)
  bl.addSubnet("240.0.0.0", 4, "ipv4");
  // Limited broadcast
  bl.addAddress("255.255.255.255", "ipv4");

  // ── IPv6 blocked ranges ──────────────────────────────────────────────────

  // Loopback
  bl.addAddress("::1", "ipv6");
  // Link-local fe80::/10
  bl.addSubnet("fe80::", 10, "ipv6");
  // Multicast ff00::/8
  bl.addSubnet("ff00::", 8, "ipv6");
  // Unspecified
  bl.addAddress("::", "ipv6");
  // Unique-local fc00::/7
  bl.addSubnet("fc00::", 7, "ipv6");
  // NAT64 well-known prefix (RFC 6052) — lower 32 bits encode an IPv4 address
  bl.addSubnet("64:ff9b::", 96, "ipv6");
  // 6to4 (RFC 3056) — bits 16–47 encode an IPv4 address
  bl.addSubnet("2002::", 16, "ipv6");

  // ── IPv4-mapped IPv6 equivalents (::ffff:<ipv4>) ─────────────────────────
  //
  // node:net BlockList.check() correctly handles the standard ::ffff:a.b.c.d
  // dotted-decimal notation. For hex-groups notation (e.g. ::ffff:7f00:1),
  // Node normalises that to the dotted form before checking, so the IPv4
  // subnets added above suffice for those inputs too — but we add the
  // mapped subnets explicitly for belt-and-suspenders.
  bl.addSubnet("::ffff:10.0.0.0", 104, "ipv6");     // 10/8
  bl.addSubnet("::ffff:172.16.0.0", 108, "ipv6");   // 172.16/12
  bl.addSubnet("::ffff:192.168.0.0", 112, "ipv6");  // 192.168/16
  bl.addSubnet("::ffff:127.0.0.0", 104, "ipv6");    // 127/8  loopback
  bl.addSubnet("::ffff:169.254.0.0", 112, "ipv6");  // 169.254/16 link-local
  bl.addSubnet("::ffff:100.64.0.0", 106, "ipv6");   // 100.64/10 CGNAT
  bl.addSubnet("::ffff:224.0.0.0", 100, "ipv6");    // 224/4 multicast
  bl.addSubnet("::ffff:0.0.0.0", 104, "ipv6");      // 0/8 this-network
  // Reserved/experimental and broadcast — IPv4-mapped forms
  bl.addSubnet("::ffff:240.0.0.0", 100, "ipv6");    // 240/4 reserved
  bl.addAddress("::ffff:255.255.255.255", "ipv6");  // limited broadcast mapped

  // ── Special-purpose ranges that are not globally reachable ───────────────
  //
  // IPv4 (RFC 6890 registry) with their IPv4-mapped forms.
  const specialV4: Array<[string, number]> = [
    ["192.0.0.0", 24],    // IETF protocol assignments
    ["192.0.2.0", 24],    // TEST-NET-1 documentation
    ["198.18.0.0", 15],   // benchmarking
    ["198.51.100.0", 24], // TEST-NET-2 documentation
    ["203.0.113.0", 24],  // TEST-NET-3 documentation
    ["192.88.99.0", 24],  // deprecated 6to4 relay anycast
  ];
  for (const [net, prefix] of specialV4) {
    bl.addSubnet(net, prefix, "ipv4");
    bl.addSubnet(`::ffff:${net}`, 96 + prefix, "ipv6");
  }

  // IPv6
  bl.addSubnet("fec0::", 10, "ipv6");      // deprecated site-local
  bl.addSubnet("2001::", 32, "ipv6");      // Teredo (embeds an IPv4 address)
  bl.addSubnet("2001:db8::", 32, "ipv6");  // documentation
  bl.addSubnet("100::", 64, "ipv6");       // discard-only
  bl.addSubnet("64:ff9b:1::", 48, "ipv6"); // local-use NAT64 (RFC 8215)
  bl.addSubnet("::", 96, "ipv6");          // IPv4-compatible (deprecated), includes :: and ::1
  bl.addSubnet("::ffff:0:0:0", 96, "ipv6"); // IPv4-translated (RFC 2765 SIIT)

  return bl;
}

const BLOCK_LIST = buildBlockList();

// ── checkIp ───────────────────────────────────────────────────────────────────

/**
 * Returns `true` when `ip` is safe to connect to (public routable),
 * `false` when it falls in any blocked range.
 *
 * Handles:
 *   - IPv4 dotted-decimal  (e.g. `10.0.0.1`)
 *   - IPv6 colon notation  (e.g. `fe80::1`, `::1`)
 *   - IPv4-mapped IPv6     (e.g. `::ffff:10.0.0.1`, hex form `::ffff:7f00:1`)
 */
export function checkIp(ip: string): boolean {
  if (isIPv4(ip)) {
    return !BLOCK_LIST.check(ip, "ipv4");
  }
  if (isIPv6(ip)) {
    return !BLOCK_LIST.check(ip, "ipv6");
  }
  // Unrecognised format — block by default.
  return false;
}

// ── Reserved-name check ───────────────────────────────────────────────────────

/**
 * Returns `true` when the hostname is a reserved name that must never be
 * resolved or connected to.
 *
 * RFC 2606 / 6761 reserved names:
 *   - `localhost`
 *   - `example.*`  (example.com, example.net, example.org, example.edu, …)
 *   - `*.test`
 *   - `*.invalid`
 *   - `*.localhost`
 */
export function isReservedName(hostname: string): boolean {
  const h = hostname.toLowerCase();
  if (h === "localhost") return true;
  if (h.endsWith(".localhost")) return true;
  if (h.endsWith(".test")) return true;
  if (h.endsWith(".invalid")) return true;
  // example.* — covers example.com, example.net, example.org, example.edu, etc.
  if (h === "example.com" || h === "example.net" || h === "example.org") {
    return true;
  }
  // Generic: "example." followed by any TLD
  if (/^example\.[a-z]{2,}$/i.test(h)) return true;
  return false;
}

// ── IP-literal detection ──────────────────────────────────────────────────────

/**
 * Extract the hostname from a parsed URL and determine if it is an IP literal.
 * Returns `{ isLiteral: true, ip }` for IP literals, `{ isLiteral: false }` otherwise.
 *
 * URL API brackets IPv6 addresses (e.g. `[::1]` → hostname `[::1]`).
 * We strip the brackets before passing to `checkIp`.
 */
function parseHostname(parsedUrl: URL): { isLiteral: true; ip: string } | { isLiteral: false } {
  const h = parsedUrl.hostname;
  // IPv6 literal is wrapped in brackets by the URL parser
  if (h.startsWith("[") && h.endsWith("]")) {
    return { isLiteral: true, ip: h.slice(1, -1) };
  }
  if (isIPv4(h)) {
    return { isLiteral: true, ip: h };
  }
  return { isLiteral: false };
}

// ── Scheduler key ─────────────────────────────────────────────────────────────

const WAYBACK_HOST = "web.archive.org";

/**
 * The Scheduler key for a hostname: its registrable domain (ICANN suffixes
 * only, so `alice.github.io` and `bob.github.io` share `github.io`), which
 * keeps the per-host limit across subdomains of one operator.
 * `web.archive.org` keeps its full name so the Wayback slot applies.
 * IP literals (with or without IPv6 brackets) and names with no registrable
 * domain are keyed by themselves.
 */
export function schedulerKey(hostname: string): string {
  const h = bareHostname(hostname);
  if (h === WAYBACK_HOST) return WAYBACK_HOST;
  if (isIPv4(h) || isIPv6(h)) return h;
  return icannRegistrableDomain(h);
}

// ── guardedFetch ──────────────────────────────────────────────────────────────

/** Why the guard refused a URL. Callers branch on this instead of the message. */
export type SsrfErrorCode =
  | "blocked-ip" // IP literal or resolved address in a blocked range
  | "reserved-name" // RFC 2606/6761 reserved hostname
  | "bad-scheme" // not http or https
  | "invalid-url" // URL or redirect Location does not parse
  | "dns-nxdomain" // the name does not exist
  | "dns-nodata" // the name exists but has no A/AAAA records
  | "dns-error"; // resolver failure (SERVFAIL, timeout, ...)

export class SsrfError extends Error {
  readonly code: SsrfErrorCode;

  /**
   * @param code Defaults to `blocked-ip` for callers that pass a message only.
   *             Messages for `blocked-ip` start with `SSRF:`.
   */
  constructor(message: string, code: SsrfErrorCode = "blocked-ip") {
    super(message);
    this.name = "SsrfError";
    this.code = code;
  }
}

export class TooManyRedirectsError extends Error {
  constructor(hops: number) {
    super(`Too many redirect hops (${hops})`);
    this.name = "TooManyRedirectsError";
  }
}

export interface GuardedFetchResult {
  response: HttpResponse;
  /** Followed hops only: each 3xx URL and its status, in order. */
  redirectChain: Array<{ url: string; status: number }>;
  /** URL of `response`: the input URL, or the last redirect target followed. */
  finalUrl: string;
}

export interface GuardedFetchOptions {
  /** Maximum redirect hops before throwing TooManyRedirectsError. Default 10. */
  maxHops?: number;
  /**
   * When false, a 3xx response is returned as is (its body unread) instead of
   * being followed. Default true.
   */
  followRedirects?: boolean;
}

const DEFAULT_MAX_HOPS = 10;

/**
 * A response that can release its connection without reading the body.
 * The production HttpClient returns these; other clients may not.
 */
export type DiscardableResponse = HttpResponse & { discard(): void };

function isDiscardable(response: HttpResponse): response is DiscardableResponse {
  return typeof (response as Partial<DiscardableResponse>).discard === "function";
}

/** Releases an unread response body; responses without discard() are left alone. */
function release(response: HttpResponse): void {
  if (!isDiscardable(response)) return;
  try {
    response.discard();
  } catch {
    // Releasing is best effort; the request timeout still bounds the socket.
  }
}

/**
 * The single entry point for all outbound HTTP in packages/core.
 *
 * DNS lookups run outside the Scheduler: they take neither a host permit nor
 * the Wayback slot. Each HTTP request runs through the Scheduler keyed by
 * `schedulerKey(hostname)`. Bodies of followed redirect hops are discarded
 * at once so their sockets close.
 *
 * @param url         The URL to fetch (must be http or https).
 * @param options     HTTP options excluding `approvedIps` (we fill that in).
 * @param ports       At minimum `http` and `dns` ports.
 * @param scheduler   Concurrency scheduler — wraps each HTTP request.
 * @param maxHopsOrOptions  Maximum redirect hops (default 10), or GuardedFetchOptions.
 */
export async function guardedFetch(
  url: string,
  options: Omit<HttpRequestOptions, "approvedIps">,
  ports: Pick<Ports, "http" | "dns">,
  scheduler: SchedulerLike,
  maxHopsOrOptions: number | GuardedFetchOptions = DEFAULT_MAX_HOPS,
): Promise<GuardedFetchResult> {
  const opts: GuardedFetchOptions =
    typeof maxHopsOrOptions === "number" ? { maxHops: maxHopsOrOptions } : maxHopsOrOptions;
  const maxHops = opts.maxHops ?? DEFAULT_MAX_HOPS;
  const followRedirects = opts.followRedirects ?? true;

  const redirectChain: Array<{ url: string; status: number }> = [];
  let currentUrl = url;
  let hopCount = 0;

  while (true) {
    // ── 1. Parse and scheme check ──────────────────────────────────────────
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(currentUrl);
    } catch {
      throw new SsrfError(`Invalid URL: ${currentUrl}`, "invalid-url");
    }

    if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
      throw new SsrfError(
        `Scheme "${parsedUrl.protocol}" is not http or https`,
        "bad-scheme",
      );
    }

    // ── 2. Reserved-name check ─────────────────────────────────────────────
    if (isReservedName(parsedUrl.hostname)) {
      throw new SsrfError(
        `Hostname "${parsedUrl.hostname}" is a reserved name`,
        "reserved-name",
      );
    }

    // ── 3. IP-literal shortcut or DNS resolution ───────────────────────────
    const hostInfo = parseHostname(parsedUrl);
    let approvedIps: string[];

    if (hostInfo.isLiteral) {
      // Skip DNS; check IP directly.
      if (!checkIp(hostInfo.ip)) {
        throw new SsrfError(
          `SSRF: IP literal ${hostInfo.ip} is in a blocked range`,
          "blocked-ip",
        );
      }
      approvedIps = [hostInfo.ip];
    } else {
      // DNS resolution, outside the Scheduler (no host permit, no Wayback slot).
      const dnsResult = await ports.dns.resolve(parsedUrl.hostname);

      if (dnsResult.status === "nxdomain") {
        throw new SsrfError(`DNS NXDOMAIN for ${parsedUrl.hostname}`, "dns-nxdomain");
      }
      if (dnsResult.status === "nodata" || dnsResult.status === "error") {
        throw new SsrfError(
          `DNS error for ${parsedUrl.hostname}: ${
            dnsResult.status === "error" ? dnsResult.message : "nodata"
          }`,
          dnsResult.status === "error" ? "dns-error" : "dns-nodata",
        );
      }

      // Filter addresses
      const blocked = dnsResult.addresses.filter((a) => !checkIp(a));
      if (blocked.length > 0) {
        throw new SsrfError(
          `SSRF: hostname ${parsedUrl.hostname} resolved to blocked IP(s): ${blocked.join(", ")}`,
          "blocked-ip",
        );
      }
      if (dnsResult.addresses.length === 0) {
        throw new SsrfError(
          `DNS returned no addresses for ${parsedUrl.hostname}`,
          "dns-nodata",
        );
      }
      approvedIps = dnsResult.addresses;
    }

    // ── 4. HTTP fetch (through scheduler, keyed by registrable domain) ─────
    const fetchUrl = currentUrl;
    const response = await scheduler.run(schedulerKey(parsedUrl.hostname), () =>
      ports.http.fetch(fetchUrl, { ...options, approvedIps }),
    );

    // ── 5. Redirect handling ───────────────────────────────────────────────
    if (followRedirects && response.status >= 300 && response.status < 400) {
      const location = response.headers["location"] ?? response.headers["Location"];
      if (!location) {
        // No Location header — treat as final response.
        return { response, redirectChain, finalUrl: currentUrl };
      }

      // The hop's body is never read; release its socket now.
      release(response);

      // Record the current URL and its status in the chain before following the redirect.
      redirectChain.push({ url: currentUrl, status: response.status });

      hopCount++;
      if (hopCount > maxHops) {
        throw new TooManyRedirectsError(hopCount);
      }

      // Resolve the Location URL relative to the current URL.
      let nextUrl: string;
      try {
        nextUrl = new URL(location, currentUrl).toString();
      } catch {
        throw new SsrfError(`Invalid redirect Location: ${location}`, "invalid-url");
      }

      currentUrl = nextUrl;
      continue; // re-run guard on the new URL
    }

    // ── 6. Final response ─────────────────────────────────────────────────
    return { response, redirectChain, finalUrl: currentUrl };
  }
}
