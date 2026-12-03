/**
 * URL-routed fake network for classifier and scan tests. Every request is
 * answered from a route table; an unrouted URL throws, so no test can reach
 * the live network by accident.
 */

import type { DnsResolver, DnsResult } from "../../src/ports/dns.js";
import type { HttpClient, HttpRequestOptions, HttpResponse } from "../../src/ports/http.js";
import type { RdapClient, RdapResult } from "../../src/ports/rdap.js";
import type { CaptureResponse, CdxCapture, CdxQueryOptions, WaybackClient } from "../../src/ports/wayback.js";
import type { Ports } from "../../src/ports/index.js";
import { makeMockBlameProvider, makeMockGitHubClient } from "../../src/ports/mocks/index.js";

export interface Route {
  status: number;
  headers?: Record<string, string>;
  body?: string;
}

export type RouteValue = Route | ((url: string, options: HttpRequestOptions) => Route | Promise<Route>);

export const PUBLIC_IP = "93.184.216.34";

/** An HTML page whose main text has `words` distinct words built from `seed`. */
export function page(seed: string, words = 60, title = seed): string {
  const text = Array.from({ length: words }, (_, i) => `${seed}${i}`).join(" ");
  return `<!doctype html><html><head><title>${title}</title></head><body><main><h1>${title}</h1><p>${text}</p></main></body></html>`;
}

export function html(body: string, status = 200, headers: Record<string, string> = {}): Route {
  return { status, headers: { "content-type": "text/html; charset=utf-8", ...headers }, body };
}

export function redirect(status: number, location: string): Route {
  return { status, headers: { location } };
}

export interface FakeNet {
  ports: Ports;
  /** Every URL fetched, in order. */
  requests: string[];
  /** Every hostname resolved, in order. */
  resolved: string[];
  rdapLookups: string[];
  cdxQueries: Array<{ url: string; options: CdxQueryOptions }>;
  /** Number of fetches of `url`. */
  count(url: string): number;
}

export interface FakeNetOptions {
  routes?: Record<string, RouteValue>;
  /** Answer for any URL not in `routes` (default: throw). */
  fallback?: RouteValue;
  dns?: Record<string, DnsResult>;
  ns?: Record<string, string[]>;
  rdap?: Record<string, RdapResult> | ((domain: string) => Promise<RdapResult>);
  cdx?: (url: string, options: CdxQueryOptions) => CdxCapture[] | Promise<CdxCapture[]>;
  captures?: Record<string, CaptureResponse>;
}

function response(route: Route): HttpResponse {
  const body = route.body ?? "";
  return {
    status: route.status,
    headers: route.headers ?? {},
    bodyText: async () => body,
    bodyBuffer: async () => Buffer.from(body, "utf8"),
  };
}

export function fakeNet(options: FakeNetOptions = {}): FakeNet {
  const requests: string[] = [];
  const resolved: string[] = [];
  const rdapLookups: string[] = [];
  const cdxQueries: Array<{ url: string; options: CdxQueryOptions }> = [];
  const routes = options.routes ?? {};

  const http: HttpClient = {
    async fetch(url, opts) {
      if (opts.approvedIps.length === 0) throw new Error(`no approved IPs for ${url}`);
      if (opts.signal?.aborted) throw Object.assign(new Error("aborted"), { name: "AbortError" });
      requests.push(url);
      const value = routes[url] ?? options.fallback;
      if (value === undefined) throw new Error(`fake-net: unrouted URL ${url}`);
      const route = typeof value === "function" ? await value(url, opts) : value;
      return response(route);
    },
  };

  const dns: DnsResolver = {
    async resolve(hostname) {
      resolved.push(hostname);
      return options.dns?.[hostname] ?? { status: "ok", addresses: [PUBLIC_IP] };
    },
    async resolveNs(domain) {
      return options.ns?.[domain] ?? [];
    },
  };

  const rdap: RdapClient = {
    async lookup(domain) {
      rdapLookups.push(domain);
      const r = options.rdap;
      if (typeof r === "function") return r(domain);
      return r?.[domain] ?? { status: "unsupportedTld" };
    },
  };

  const wayback: WaybackClient = {
    async cdxQuery(url, opts) {
      cdxQueries.push({ url, options: opts });
      return options.cdx ? options.cdx(url, opts) : [];
    },
    async fetchCapture(timestamp, url) {
      const c = options.captures?.[`${timestamp}/${url}`];
      if (!c) throw new Error(`fake-net: no capture ${timestamp}/${url}`);
      return c;
    },
  };

  return {
    ports: { http, dns, rdap, wayback, github: makeMockGitHubClient({}), blame: makeMockBlameProvider(null) },
    requests,
    resolved,
    rdapLookups,
    cdxQueries,
    count: (url) => requests.filter((u) => u === url).length,
  };
}
