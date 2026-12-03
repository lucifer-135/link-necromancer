/**
 * URL-routed fake ports for scans in Action tests. An unrouted URL answers
 * the fallback (404 by default); nothing reaches the network.
 */

import type { CdxCapture, CdxQueryOptions, Ports } from "@link-necromancer/core/pure";
import { makeMockBlameProvider, makeMockGitHubClient } from "@link-necromancer/core/testing";

export interface Route {
  status: number;
  headers?: Record<string, string>;
  body?: string;
}

export interface FakeNet {
  ports: Ports;
  requests: string[];
  cdxQueries: Array<{ url: string; options: CdxQueryOptions }>;
}

export function page(seed: string, words = 60, title = seed): string {
  const text = Array.from({ length: words }, (_, i) => `${seed}${i}`).join(" ");
  return `<!doctype html><html><head><title>${title}</title></head><body><main><h1>${title}</h1><p>${text}</p></main></body></html>`;
}

export function html(body: string, status = 200): Route {
  return { status, headers: { "content-type": "text/html; charset=utf-8" }, body };
}

export function fakeNet(
  routes: Record<string, Route> = {},
  o: { fallback?: Route; cdx?: (url: string, options: CdxQueryOptions) => CdxCapture[] } = {},
): FakeNet {
  const requests: string[] = [];
  const cdxQueries: FakeNet["cdxQueries"] = [];
  const fallback = o.fallback ?? { status: 404, headers: { "content-type": "text/html" }, body: "<p>missing</p>" };
  const ports: Ports = {
    http: {
      async fetch(url, opts) {
        if (opts.approvedIps.length === 0) throw new Error(`no approved IPs for ${url}`);
        requests.push(url);
        const r = routes[url] ?? fallback;
        const body = r.body ?? "";
        return {
          status: r.status,
          headers: r.headers ?? {},
          bodyText: async () => body,
          bodyBuffer: async () => Buffer.from(body, "utf8"),
        };
      },
    },
    dns: {
      resolve: async () => ({ status: "ok", addresses: ["93.184.216.34"] }),
      resolveNs: async () => [],
    },
    rdap: { lookup: async () => ({ status: "unsupportedTld" }) },
    wayback: {
      async cdxQuery(url, options) {
        cdxQueries.push({ url, options });
        return o.cdx ? o.cdx(url, options) : [];
      },
      async fetchCapture() {
        throw new Error("fake-net: no captures");
      },
    },
    github: makeMockGitHubClient({}),
    blame: makeMockBlameProvider(null),
  };
  return { ports, requests, cdxQueries };
}
