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
 *     on each Location URL before connecting.
 *   - Returns the final `HttpResponse` and the full redirect chain.
 */

import { BlockList, isIPv4, isIPv6 } from "node:net";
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

// ── guardedFetch ──────────────────────────────────────────────────────────────

export class SsrfError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SsrfError";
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
  redirectChain: Array<{ url: string; status: number }>;
}

/**
 * The single entry point for all outbound HTTP in packages/core.
 *
 * @param url         The URL to fetch (must be http or https).
 * @param options     HTTP options excluding `approvedIps` (we fill that in).
 * @param ports       At minimum `http` and `dns` ports.
 * @param scheduler   Concurrency scheduler — wraps each network call.
 * @param maxHops     Maximum redirect hops before throwing (default 10).
 */
export async function guardedFetch(
  url: string,
  options: Omit<HttpRequestOptions, "approvedIps">,
  ports: Pick<Ports, "http" | "dns">,
  scheduler: SchedulerLike,
  maxHops = 10,
): Promise<GuardedFetchResult> {
  const redirectChain: Array<{ url: string; status: number }> = [];
  let currentUrl = url;
  let hopCount = 0;

  while (true) {
    // ── 1. Parse and scheme check ──────────────────────────────────────────
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(currentUrl);
    } catch {
      throw new SsrfError(`Invalid URL: ${currentUrl}`);
    }

    if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
      throw new SsrfError(
        `Scheme "${parsedUrl.protocol}" is not http or https`,
      );
    }

    // ── 2. Reserved-name check ─────────────────────────────────────────────
    if (isReservedName(parsedUrl.hostname)) {
      throw new SsrfError(
        `Hostname "${parsedUrl.hostname}" is a reserved name`,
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
        );
      }
      approvedIps = [hostInfo.ip];
    } else {
      // DNS resolution
      const dnsResult = await scheduler.run(parsedUrl.hostname, () =>
        ports.dns.resolve(parsedUrl.hostname),
      );

      if (dnsResult.status === "nxdomain") {
        throw new SsrfError(`DNS NXDOMAIN for ${parsedUrl.hostname}`);
      }
      if (dnsResult.status === "nodata" || dnsResult.status === "error") {
        throw new SsrfError(
          `DNS error for ${parsedUrl.hostname}: ${
            dnsResult.status === "error" ? dnsResult.message : "nodata"
          }`,
        );
      }

      // Filter addresses
      const blocked = dnsResult.addresses.filter((a) => !checkIp(a));
      if (blocked.length > 0) {
        throw new SsrfError(
          `SSRF: hostname ${parsedUrl.hostname} resolved to blocked IP(s): ${blocked.join(", ")}`,
        );
      }
      if (dnsResult.addresses.length === 0) {
        throw new SsrfError(
          `DNS returned no addresses for ${parsedUrl.hostname}`,
        );
      }
      approvedIps = dnsResult.addresses;
    }

    // ── 4. HTTP fetch (through scheduler) ─────────────────────────────────
    const etld1 = parsedUrl.hostname; // scheduler key (Task 7 will normalise to eTLD+1)
    const response = await scheduler.run(etld1, () =>
      ports.http.fetch(currentUrl, { ...options, approvedIps }),
    );

    // ── 5. Redirect handling ───────────────────────────────────────────────
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers["location"] ?? response.headers["Location"];
      if (!location) {
        // No Location header — treat as final response.
        return { response, redirectChain };
      }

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
        throw new SsrfError(`Invalid redirect Location: ${location}`);
      }

      currentUrl = nextUrl;
      continue; // re-run guard on the new URL
    }

    // ── 6. Final response ─────────────────────────────────────────────────
    return { response, redirectChain };
  }
}
