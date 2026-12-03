/**
 * Production DnsResolver over `dns.promises.Resolver` (c-ares).
 *
 * c-ares reports NXDOMAIN as ENOTFOUND and an empty answer as ENODATA on
 * every platform, including Windows, which `dns.lookup` does not.
 */

import { promises as dnsPromises } from "node:dns";
import type { DnsResolver, DnsResult } from "./dns.js";

/** The subset of `dns.promises.Resolver` used here; injectable for tests. */
export interface ResolverLike {
  resolve4(hostname: string): Promise<string[]>;
  resolve6(hostname: string): Promise<string[]>;
  resolveNs(hostname: string): Promise<string[]>;
}

export interface DnsResolverImplOptions {
  resolver?: ResolverLike;
  /** DNS servers to query; defaults to the system configuration. */
  servers?: string[];
  /** Per-query timeout in ms passed to c-ares. Default 5000. */
  timeoutMs?: number;
  /** Attempts per server. Default 2. */
  tries?: number;
}

type FamilyOutcome =
  | { kind: "ok"; addresses: string[] }
  | { kind: "nxdomain" }
  | { kind: "nodata" }
  | { kind: "error"; message: string };

function normaliseName(name: string): string {
  let h = name.toLowerCase();
  if (h.startsWith("[") && h.endsWith("]")) h = h.slice(1, -1);
  return h.endsWith(".") ? h.slice(0, -1) : h;
}

function errorCode(err: unknown): string | undefined {
  return typeof err === "object" && err !== null
    ? (err as NodeJS.ErrnoException).code
    : undefined;
}

async function query(fn: () => Promise<string[]>): Promise<FamilyOutcome> {
  try {
    const addresses = await fn();
    return addresses.length > 0 ? { kind: "ok", addresses } : { kind: "nodata" };
  } catch (err) {
    const code = errorCode(err);
    if (code === dnsPromises.NOTFOUND) return { kind: "nxdomain" };
    if (code === dnsPromises.NODATA) return { kind: "nodata" };
    return { kind: "error", message: code ?? (err instanceof Error ? err.message : String(err)) };
  }
}

export function createDnsResolver(opts: DnsResolverImplOptions = {}): DnsResolver {
  let resolver = opts.resolver;
  if (!resolver) {
    const r = new dnsPromises.Resolver({ timeout: opts.timeoutMs ?? 5000, tries: opts.tries ?? 2 });
    if (opts.servers) r.setServers(opts.servers);
    resolver = r;
  }
  const res = resolver;

  return {
    async resolve(hostname: string): Promise<DnsResult> {
      const host = normaliseName(hostname);
      const outcomes = await Promise.all([
        query(() => res.resolve4(host)),
        query(() => res.resolve6(host)),
      ]);

      const addresses: string[] = [];
      for (const o of outcomes) {
        if (o.kind === "ok") for (const a of o.addresses) if (!addresses.includes(a)) addresses.push(a);
      }
      if (addresses.length > 0) return { status: "ok", addresses };

      const failure = outcomes.find((o) => o.kind === "error");
      if (failure && failure.kind === "error") return { status: "error", message: failure.message };
      if (outcomes.some((o) => o.kind === "nxdomain")) return { status: "nxdomain" };
      return { status: "nodata" };
    },

    async resolveNs(domain: string): Promise<string[]> {
      try {
        const names = await res.resolveNs(normaliseName(domain));
        return names.map(normaliseName);
      } catch (err) {
        const code = errorCode(err);
        if (code === dnsPromises.NOTFOUND || code === dnsPromises.NODATA) return [];
        throw err;
      }
    },
  };
}
