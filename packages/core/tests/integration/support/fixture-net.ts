/**
 * Offline ports built from recorded fixtures (core-engine task 19).
 *
 * HTTP goes through core's production HttpClient with an undici MockAgent as
 * its dispatcher, so the real request path (approved IPs, body cap, header
 * flattening) runs. DNS, RDAP, Wayback, GitHub and blame are mock ports fed
 * from the same fixture. A request with no recorded answer is listed in
 * `misses` and fails; the MockAgent also refuses every real connection, so no
 * test can reach the live network.
 */

import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MockAgent } from "undici";
import { createHttpClient } from "../../../src/ports/http-impl.js";
import { makeMockBlameProvider, makeMockGitHubClient } from "../../../src/ports/mocks/index.js";
import { RateLimitedError } from "../../../src/ports/wayback.js";
import { normalizeUrl } from "../../../src/normalize/index.js";
import type {
  CaptureResponse,
  CdxCapture,
  CdxQueryOptions,
  DnsResolver,
  DnsResult,
  HttpClient,
  Ports,
  RdapClient,
  RdapResult,
  WaybackClient,
} from "../../../src/ports/index.js";
import type { GitHubOwnerStatus } from "../../../src/ports/github.js";
import type { NecroConfig } from "../../../src/config.js";
import type { ReasonCode, Verdict } from "../../../src/verdicts.js";
import { REASON_CODE_VERDICT, VERDICT_PRECEDENCE } from "../../../src/verdicts.js";

/** Repository root, resolved from this file. */
export const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../../..",
);
export const FIXTURES_DIR = path.join(REPO_ROOT, "fixtures");

/** Address every fixture host resolves to unless the fixture says otherwise. */
export const PUBLIC_IP = "93.184.216.34";

// ── Fixture shapes (JSON) ────────────────────────────────────────────────────

export interface RecordedResponse {
  status: number;
  headers?: Record<string, string>;
  body?: string;
}

/**
 * One recorded HTTP answer. `url` ending in `/*` answers every path on that
 * origin that has no route of its own (soft-404 probes, robots.txt, sitemaps).
 * `error` replays a network failure with that error code instead of a response.
 */
export interface HttpRoute {
  url: string;
  status?: number;
  headers?: Record<string, string>;
  body?: string;
  error?: string;
}

export type RdapFixture =
  | {
      status: "registered";
      registrationDate: string | null;
      expirationDate?: string | null;
      nameservers?: string[];
    }
  | { status: "notFound" }
  | { status: "unsupportedTld" }
  | { status: "error"; message: string };

export interface WaybackFixture {
  captures?: CdxCapture[];
  /** Raw (`id_`) capture responses keyed by CDX timestamp. */
  bodies?: Record<string, RecordedResponse>;
  /** `rate-limited` throws RateLimitedError; any other value throws a plain error. */
  error?: string;
}

export interface NetFixture {
  http?: HttpRoute[];
  dns?: Record<string, DnsResult>;
  ns?: Record<string, string[]>;
  rdap?: Record<string, RdapFixture>;
  wayback?: WaybackFixture;
  github?: { owners?: Record<string, GitHubOwnerStatus> };
}

export interface FixtureNet {
  ports: Ports;
  /** Every URL fetched over HTTP, in order. */
  requests: string[];
  /** Every call that had no recorded answer. Tests assert this is empty. */
  misses: string[];
  cdxQueries: Array<{ url: string; options: CdxQueryOptions }>;
  rdapLookups: string[];
  close(): Promise<void>;
}

// ── HTTP ─────────────────────────────────────────────────────────────────────

const WILDCARD = "/*";

function requestPath(u: URL): string {
  return `${u.pathname}${u.search}`;
}

function errorWithCode(code: string): Error {
  return Object.assign(new Error(`recorded network failure ${code}`), { code });
}

interface OriginRoutes {
  exact: Map<string, HttpRoute>;
  wildcard: HttpRoute | undefined;
}

function indexRoutes(routes: readonly HttpRoute[]): Map<string, OriginRoutes> {
  const byOrigin = new Map<string, OriginRoutes>();
  for (const route of routes) {
    const isWildcard = route.url.endsWith(WILDCARD);
    const u = new URL(isWildcard ? route.url.slice(0, -1) : route.url);
    let entry = byOrigin.get(u.origin);
    if (!entry) {
      entry = { exact: new Map(), wildcard: undefined };
      byOrigin.set(u.origin, entry);
    }
    if (isWildcard) entry.wildcard = route;
    else entry.exact.set(requestPath(u), route);
  }
  return byOrigin;
}

function routeFor(byOrigin: Map<string, OriginRoutes>, url: string): HttpRoute | undefined {
  const u = new URL(url);
  const entry = byOrigin.get(u.origin);
  return entry?.exact.get(requestPath(u)) ?? entry?.wildcard;
}

function intercept(agent: MockAgent, origin: string, routes: OriginRoutes): void {
  const pool = agent.get(origin);
  const reply = (path: string | ((p: string) => boolean), route: HttpRoute): void => {
    const scope = pool.intercept({ path, method: "GET" });
    if (route.error !== undefined) {
      scope.replyWithError(errorWithCode(route.error)).persist();
    } else {
      scope
        .reply(route.status ?? 200, route.body ?? "", { headers: route.headers ?? {} })
        .persist();
    }
  };
  for (const [p, route] of routes.exact) reply(p, route);
  const wildcard = routes.wildcard;
  if (wildcard) reply((p) => !routes.exact.has(p), wildcard);
}

// ── Wayback ──────────────────────────────────────────────────────────────────

/**
 * The part of a URL the CDX index matches on (its "urlkey"): host without
 * `www.` and without a port, path and query. The scheme is ignored, so a
 * capture recorded as `http://host:80/` answers a query for `https://host/`.
 */
function cdxKey(url: string): string {
  try {
    const u = new URL(normalizeUrl(url));
    return `${u.hostname.replace(/^www\./, "")}${u.pathname}${u.search}`;
  } catch {
    return url;
  }
}

function sameUrl(a: string, b: string): boolean {
  return cdxKey(a) === cdxKey(b);
}

function toTimestamp(d: Date): string {
  return d.toISOString().replace(/[-:T]/g, "").slice(0, 14);
}

function queryCaptures(
  all: readonly CdxCapture[],
  url: string,
  options: CdxQueryOptions,
): CdxCapture[] {
  let out = all.filter((c) => sameUrl(c.url, url));
  if (options.statusFilter) out = out.filter((c) => options.statusFilter!.includes(c.status));
  if (options.before) {
    const before = toTimestamp(options.before);
    out = out.filter((c) => c.timestamp < before);
  }
  if (options.after) {
    const after = toTimestamp(options.after);
    out = out.filter((c) => c.timestamp > after);
  }
  if (options.sort === "newest")
    out = [...out].sort((a, b) => b.timestamp.localeCompare(a.timestamp));
  else if (options.sort === "oldest")
    out = [...out].sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  else if (options.sort === "closest" && options.nearDate) {
    const near = options.nearDate.getTime();
    const time = (c: CdxCapture): number =>
      Date.UTC(
        Number(c.timestamp.slice(0, 4)),
        Number(c.timestamp.slice(4, 6)) - 1,
        Number(c.timestamp.slice(6, 8)),
        Number(c.timestamp.slice(8, 10)),
        Number(c.timestamp.slice(10, 12)),
        Number(c.timestamp.slice(12, 14)),
      );
    out = [...out].sort((a, b) => Math.abs(time(a) - near) - Math.abs(time(b) - near));
  }
  return options.limit !== undefined ? out.slice(0, options.limit) : out;
}

// ── RDAP ─────────────────────────────────────────────────────────────────────

function toRdapResult(f: RdapFixture): RdapResult {
  if (f.status !== "registered") return f;
  return {
    status: "registered",
    registrationDate: f.registrationDate === null ? null : new Date(f.registrationDate),
    expirationDate: f.expirationDate ? new Date(f.expirationDate) : null,
    nameservers: f.nameservers ?? [],
  };
}

// ── Ports ────────────────────────────────────────────────────────────────────

/** Ports that answer only from `fixture`. `linkedAt` is what blame returns for every line. */
export function fixtureNet(
  fixture: NetFixture,
  options: { linkedAt?: Date | null } = {},
): FixtureNet {
  const requests: string[] = [];
  const misses: string[] = [];
  const cdxQueries: Array<{ url: string; options: CdxQueryOptions }> = [];
  const rdapLookups: string[] = [];

  const agent = new MockAgent();
  agent.disableNetConnect();
  const routes = indexRoutes(fixture.http ?? []);
  for (const [origin, entry] of routes) intercept(agent, origin, entry);
  const production = createHttpClient({ dispatcher: agent });

  const http: HttpClient = {
    async fetch(url, opts) {
      requests.push(url);
      if (routeFor(routes, url) === undefined) {
        misses.push(`http ${url}`);
        throw new Error(`fixture-net: no recorded response for ${url}`);
      }
      return production.fetch(url, opts);
    },
  };

  const dns: DnsResolver = {
    async resolve(hostname) {
      return fixture.dns?.[hostname] ?? { status: "ok", addresses: [PUBLIC_IP] };
    },
    async resolveNs(domain) {
      return fixture.ns?.[domain] ?? [];
    },
  };

  const rdap: RdapClient = {
    async lookup(domain) {
      rdapLookups.push(domain);
      const f = fixture.rdap?.[domain];
      return f ? toRdapResult(f) : { status: "unsupportedTld" };
    },
  };

  const recorded = fixture.wayback ?? {};
  const wayback: WaybackClient = {
    async cdxQuery(url, opts) {
      cdxQueries.push({ url, options: opts });
      if (recorded.error === "rate-limited") throw new RateLimitedError(0);
      if (recorded.error !== undefined)
        throw new Error(`recorded archive failure: ${recorded.error}`);
      return queryCaptures(recorded.captures ?? [], url, opts);
    },
    async fetchCapture(timestamp, url): Promise<CaptureResponse> {
      const body = recorded.bodies?.[timestamp];
      if (!body) {
        misses.push(`capture ${timestamp} ${url}`);
        throw new Error(`fixture-net: no recorded capture ${timestamp} ${url}`);
      }
      return { status: body.status, headers: body.headers ?? {}, body: body.body ?? "" };
    },
  };

  const ports: Ports = {
    http,
    dns,
    rdap,
    wayback,
    github: makeMockGitHubClient({ ownerStatuses: fixture.github?.owners ?? {} }),
    blame: makeMockBlameProvider(options.linkedAt ?? null),
  };

  return { ports, requests, misses, cdxQueries, rdapLookups, close: () => agent.close() };
}

// ── Scenarios ────────────────────────────────────────────────────────────────

export interface ScenarioExpectation {
  verdict: Verdict;
  reasonCode: ReasonCode;
  confidence: number;
  unverified?: boolean;
  /** Subset of `JSON.parse(JSON.stringify(finding.evidence))`. */
  evidence?: Record<string, unknown>;
  /** Bounds for `evidence.seance.drift`. */
  drift?: { min?: number; max?: number };
  /** Number of HTTP requests for the linked URL itself (retries included). */
  attempts?: number;
  /** First fix candidate `resurrect` returns. */
  firstFix?: { source: string; url: string; confidence: number; autoApply: boolean };
}

export interface Scenario extends NetFixture {
  name: string;
  description: string;
  /** Why the scenario uses the names it uses, where that matters. */
  note?: string;
  url: string;
  linkedAt?: string | null;
  config?: NecroConfig;
  expect: ScenarioExpectation;
}

export const SCENARIO_DIR = path.join(FIXTURES_DIR, "core", "scenarios");

function isVerdict(v: unknown): v is Verdict {
  return typeof v === "string" && (VERDICT_PRECEDENCE as readonly string[]).includes(v);
}

function isReasonCode(v: unknown): v is ReasonCode {
  return typeof v === "string" && Object.prototype.hasOwnProperty.call(REASON_CODE_VERDICT, v);
}

/** Parses one scenario file and checks the fields every test relies on. */
export function parseScenario(text: string, file: string): Scenario {
  const value: unknown = JSON.parse(text);
  if (typeof value !== "object" || value === null) throw new Error(`${file}: not an object`);
  const s = value as Partial<Scenario>;
  if (typeof s.name !== "string" || `${s.name}.json` !== path.basename(file)) {
    throw new Error(`${file}: name must match the file name`);
  }
  if (typeof s.description !== "string" || s.description === "")
    throw new Error(`${file}: description missing`);
  if (typeof s.url !== "string") throw new Error(`${file}: url missing`);
  const e = s.expect;
  if (
    !e ||
    !isVerdict(e.verdict) ||
    !isReasonCode(e.reasonCode) ||
    typeof e.confidence !== "number"
  ) {
    throw new Error(`${file}: expect needs verdict, reasonCode and confidence`);
  }
  if (REASON_CODE_VERDICT[e.reasonCode] !== e.verdict) {
    throw new Error(`${file}: ${e.reasonCode} does not belong to ${e.verdict}`);
  }
  return s as Scenario;
}

export function loadScenarios(): Scenario[] {
  return readdirSync(SCENARIO_DIR)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((f) => parseScenario(readFileSync(path.join(SCENARIO_DIR, f), "utf8"), f));
}

export function readJson(...segments: string[]): unknown {
  return JSON.parse(readFileSync(path.join(FIXTURES_DIR, ...segments), "utf8"));
}
