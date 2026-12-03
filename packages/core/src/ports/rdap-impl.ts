/**
 * Production RdapClient.
 *
 * Every request (the IANA bootstrap file and each domain query) goes through
 * guardedFetch, so the SSRF guard applies to RDAP servers and to any redirect
 * they issue.
 *
 * Callers wrap `lookup()` in `Scheduler.run()`. The scheduler passed to
 * guardedFetch here defaults to a pass-through so that a lookup does not try
 * to take a second permit from the scheduler that is already running it.
 */

import { guardedFetch, type SchedulerLike } from "../check/ssrf.js";
import type { DnsResolver } from "./dns.js";
import type { HttpClient } from "./http.js";
import type { RdapClient, RdapResult } from "./rdap.js";

export const IANA_RDAP_BOOTSTRAP_URL = "https://data.iana.org/rdap/dns.json";
const RDAP_TIMEOUT_MS = 10_000;

export interface RdapClientImplOptions {
  http: HttpClient;
  dns: DnsResolver;
  scheduler?: SchedulerLike;
  bootstrapUrl?: string;
  timeoutMs?: number;
}

const passThrough: SchedulerLike = { run: (_host, fn) => fn() };

/** TLD (lowercase, no dots) → RDAP base URLs. */
type Bootstrap = Map<string, string[]>;

function parseBootstrap(text: string): Bootstrap {
  const json: unknown = JSON.parse(text);
  const services = (json as { services?: unknown }).services;
  if (!Array.isArray(services)) throw new Error("RDAP bootstrap has no services array");
  const map: Bootstrap = new Map();
  for (const svc of services) {
    if (!Array.isArray(svc) || !Array.isArray(svc[0]) || !Array.isArray(svc[1])) continue;
    const urls = (svc[1] as unknown[]).filter((u): u is string => typeof u === "string");
    const httpsFirst = [...urls.filter((u) => u.startsWith("https:")), ...urls.filter((u) => !u.startsWith("https:"))];
    for (const tld of svc[0] as unknown[]) {
      if (typeof tld === "string") map.set(tld.toLowerCase(), httpsFirst);
    }
  }
  return map;
}

/** Longest bootstrap entry that is a label-suffix of `domain`. */
function findServer(bootstrap: Bootstrap, domain: string): string | undefined {
  const labels = domain.split(".");
  for (let i = 1; i < labels.length; i++) {
    const suffix = labels.slice(i).join(".");
    const urls = bootstrap.get(suffix);
    if (urls && urls.length > 0) return urls[0];
  }
  return undefined;
}

function domainUrl(server: string, domain: string): string {
  const base = server.endsWith("/") ? server : `${server}/`;
  return `${base}domain/${encodeURIComponent(domain)}`;
}

function parseDate(v: unknown): Date | null {
  if (typeof v !== "string") return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

function parseDomainResponse(text: string): RdapResult {
  const json: unknown = JSON.parse(text);
  if (typeof json !== "object" || json === null) throw new Error("RDAP response is not an object");
  const { events, nameservers } = json as { events?: unknown; nameservers?: unknown };

  const eventDate = (action: string): Date | null => {
    if (!Array.isArray(events)) return null;
    for (const e of events) {
      if (typeof e === "object" && e !== null && (e as { eventAction?: unknown }).eventAction === action) {
        return parseDate((e as { eventDate?: unknown }).eventDate);
      }
    }
    return null;
  };

  const ns: string[] = [];
  if (Array.isArray(nameservers)) {
    for (const n of nameservers) {
      const name = typeof n === "object" && n !== null ? (n as { ldhName?: unknown }).ldhName : undefined;
      if (typeof name === "string") ns.push(name.toLowerCase().replace(/\.$/, ""));
    }
  }

  return {
    status: "registered",
    registrationDate: eventDate("registration"),
    expirationDate: eventDate("expiration"),
    nameservers: ns,
  };
}

function errorResult(err: unknown): RdapResult {
  return { status: "error", message: err instanceof Error ? `${err.name}: ${err.message}` : String(err) };
}

export function createRdapClient(opts: RdapClientImplOptions): RdapClient {
  const ports = { http: opts.http, dns: opts.dns };
  const scheduler = opts.scheduler ?? passThrough;
  const bootstrapUrl = opts.bootstrapUrl ?? IANA_RDAP_BOOTSTRAP_URL;
  const timeoutMs = Math.min(opts.timeoutMs ?? RDAP_TIMEOUT_MS, RDAP_TIMEOUT_MS);
  let bootstrap: Promise<Bootstrap> | undefined;

  async function get(url: string, accept: string): Promise<{ status: number; text: () => Promise<string> }> {
    const { response } = await guardedFetch(
      url,
      {
        method: "GET",
        headers: { accept },
        redirect: "manual",
        signal: AbortSignal.timeout(timeoutMs),
      },
      ports,
      scheduler,
    );
    return { status: response.status, text: () => response.bodyText() };
  }

  function loadBootstrap(): Promise<Bootstrap> {
    bootstrap ??= (async () => {
      const res = await get(bootstrapUrl, "application/json");
      if (res.status !== 200) throw new Error(`RDAP bootstrap returned HTTP ${res.status}`);
      return parseBootstrap(await res.text());
    })();
    // A failed load is not remembered; the next lookup tries again.
    bootstrap.catch(() => {
      bootstrap = undefined;
    });
    return bootstrap;
  }

  return {
    async lookup(domain: string): Promise<RdapResult> {
      const name = domain.toLowerCase().replace(/\.$/, "");
      let server: string | undefined;
      try {
        server = findServer(await loadBootstrap(), name);
      } catch (err) {
        return errorResult(err);
      }
      if (server === undefined) return { status: "unsupportedTld" };

      try {
        const res = await get(domainUrl(server, name), "application/rdap+json, application/json");
        if (res.status === 404) return { status: "notFound" };
        if (res.status !== 200) return { status: "error", message: `RDAP returned HTTP ${res.status}` };
        return parseDomainResponse(await res.text());
      } catch (err) {
        return errorResult(err);
      }
    },
  };
}
