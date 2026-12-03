/**
 * URL-routed fake ports and a ToolContext built on them. Every request is
 * answered from a route table and recorded; an unrouted URL throws, so no
 * test can reach the network.
 */
import { createGit } from "@link-necromancer/core/node";
import { makeMockBlameProvider, makeMockGitHubClient } from "@link-necromancer/core/testing";
import type {
  CaptureResponse,
  CdxCapture,
  CdxQueryOptions,
  DnsResult,
  HttpRequestOptions,
  HttpResponse,
  Ports,
  RdapResult,
} from "@link-necromancer/core";
import { Busy, createSharedRuntime } from "../../src/runtime.js";
import { CORE_API, type CoreApi, type RootsProvider, type ToolContext } from "../../src/tools/context.js";

export interface Route {
  status: number;
  headers?: Record<string, string>;
  body?: string;
}

export type RouteValue = Route | ((url: string, options: HttpRequestOptions) => Route | Promise<Route>);

export const PUBLIC_IP = "93.184.216.34";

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

export interface FakeNetOptions {
  routes?: Record<string, RouteValue>;
  fallback?: RouteValue;
  dns?: Record<string, DnsResult>;
  rdap?: Record<string, RdapResult>;
  cdx?: (url: string, options: CdxQueryOptions) => CdxCapture[] | Promise<CdxCapture[]>;
  captures?: Record<string, CaptureResponse>;
}

export interface FakeNet {
  ports: Ports;
  /** Every fetched URL, DNS name, RDAP domain and CDX query, in order. */
  requests: string[];
  resolved: string[];
  rdapLookups: string[];
  cdxQueries: Array<{ url: string; options: CdxQueryOptions }>;
  captureFetches: string[];
  /** Total calls across all ports. */
  calls(): number;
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
  const captureFetches: string[] = [];
  const routes = options.routes ?? {};
  let githubCalls = 0;
  const github = makeMockGitHubClient({});
  const countedGithub: Ports["github"] = {
    graphqlBlame: (...a) => (githubCalls++, github.graphqlBlame(...a)),
    repoTree: (...a) => (githubCalls++, github.repoTree(...a)),
    resolveRename: (...a) => (githubCalls++, github.resolveRename(...a)),
    ownerStatus: (...a) => (githubCalls++, github.ownerStatus(...a)),
  };
  const ports: Ports = {
    http: {
      async fetch(url, opts) {
        if (opts.approvedIps.length === 0) throw new Error(`no approved IPs for ${url}`);
        if (opts.signal?.aborted) throw Object.assign(new Error("aborted"), { name: "AbortError" });
        requests.push(url);
        const value = routes[url] ?? options.fallback;
        if (value === undefined) throw new Error(`fake-net: unrouted URL ${url}`);
        return response(typeof value === "function" ? await value(url, opts) : value);
      },
    },
    dns: {
      async resolve(hostname) {
        resolved.push(hostname);
        return options.dns?.[hostname] ?? { status: "ok", addresses: [PUBLIC_IP] };
      },
      async resolveNs() {
        return [];
      },
    },
    rdap: {
      async lookup(domain) {
        rdapLookups.push(domain);
        return options.rdap?.[domain] ?? { status: "unsupportedTld" };
      },
    },
    wayback: {
      async cdxQuery(url, opts) {
        cdxQueries.push({ url, options: opts });
        return options.cdx ? options.cdx(url, opts) : [];
      },
      async fetchCapture(timestamp, url) {
        captureFetches.push(`${timestamp}/${url}`);
        const c = options.captures?.[`${timestamp}/${url}`];
        if (!c) throw new Error(`fake-net: no capture ${timestamp}/${url}`);
        return c;
      },
    },
    github: countedGithub,
    blame: makeMockBlameProvider(null),
  };
  return {
    ports,
    requests,
    resolved,
    rdapLookups,
    cdxQueries,
    captureFetches,
    calls: () =>
      requests.length +
      resolved.length +
      rdapLookups.length +
      cdxQueries.length +
      captureFetches.length +
      githubCalls,
  };
}

export interface TestContextOptions {
  roots?: string[] | RootsProvider;
  core?: Partial<CoreApi>;
  /** Ports for scan_path; default the same fake ports (blame null). */
  scanPorts?: ToolContext["scanPorts"];
}

export function testContext(net: FakeNet, opts: TestContextOptions = {}): ToolContext {
  const roots = opts.roots ?? [];
  return {
    core: { ...CORE_API, ...opts.core },
    ports: net.ports,
    scanPorts: opts.scanPorts ?? (() => net.ports),
    createGit: (root) => createGit(root),
    shared: createSharedRuntime(),
    roots: Array.isArray(roots) ? { get: async () => [...roots] } : roots,
    busy: new Busy(),
  };
}

export const NEVER = new AbortController().signal;
