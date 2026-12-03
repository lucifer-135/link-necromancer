/**
 * Offline end to end (task 8.3): the browser controller runs the plan, check
 * and recall handlers in-process over the files of examples/haunted-docs,
 * with the core classifier, séance and resurrection, and fake ports that
 * answer from fixtures/haunted-docs/recorded.json and
 * fixtures/web/haunted/history.json. Nothing reaches the network.
 */

import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type {
  CaptureResponse,
  CdxCapture,
  CdxQueryOptions,
  DnsResolver,
  HttpClient,
  HttpResponse,
  Ports,
  RdapClient,
  ReasonCode,
  Verdict,
  WaybackClient,
} from "@link-necromancer/core/pure";
import { makeMockGitHubClient, resetWaybackSlotForTesting } from "@link-necromancer/core/testing";
import { buildComparison } from "../lib/compare/comparison";
import type { PrefetchedBlame } from "../lib/ports/blame";
import type { PlanTreeEntry } from "../lib/ports/github-plan";
import { createRateLimiter } from "../lib/rate-limit";
import { createApiClient } from "../lib/scan/api-client";
import { runScan } from "../lib/scan/controller";
import { buildExport } from "../lib/scan/export";
import { comparisonInput, planView } from "../lib/scan/selectors";
import { initialScanState, scanReducer, type ScanEvent, type ScanState } from "../lib/scan/state";
import { createApiBudget } from "../lib/ports/api-fetch";
import { deriveKeys, type ServerConfig } from "../lib/server-config";
import { createCheckHandler } from "../lib/server/check";
import { createPlanHandler } from "../lib/server/plan";
import { createSeanceHandler } from "../lib/server/seance";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const DEMO = join(root, "examples/haunted-docs");
const readJson = (...p: string[]): unknown => JSON.parse(readFileSync(join(root, ...p), "utf8"));

interface Route {
  url: string;
  status: number;
  headers?: Record<string, string>;
  body?: string;
}
interface Recorded {
  http: Route[];
  ns: Record<string, string[]>;
  github: { owners: Record<string, "exists" | "missing"> };
}
interface History {
  repo: { owner: string; repo: string; branch: string; sha: string };
  /** Answers that replace recorded ones; the recorded bodies are cut too short for a séance. */
  http: Route[];
  blame: Record<string, { date: string; oid: string }>;
  wayback: { captures: CdxCapture[]; bodies: Record<string, { status: number; headers: Record<string, string>; body: string }> };
}
interface ExpectedLink {
  file: string;
  url: string;
  verdict: Verdict;
  reasonCode: ReasonCode;
}

const recorded = readJson("fixtures/haunted-docs/recorded.json") as Recorded;
const history = readJson("fixtures/web/haunted/history.json") as History;
// The web app scans Markdown, HTML, text and package.json files; workflow files are the CLI's and the Action's.
const expected = (readJson("fixtures/haunted-docs/expected.json") as { links: ExpectedLink[] }).links.filter((l) => !l.file.startsWith(".github/"));

// ── Fake ports ──────────────────────────────────────────────────────────────

function fakeHttp(): HttpClient & { unrouted: string[] } {
  const exact = new Map<string, Route>();
  const wildcard = new Map<string, Route>();
  for (const r of [...recorded.http, ...history.http]) {
    if (r.url.endsWith("/*")) wildcard.set(new URL(r.url.slice(0, -1)).origin, r);
    else exact.set(r.url, r);
  }
  const unrouted: string[] = [];
  return {
    unrouted,
    async fetch(url): Promise<HttpResponse> {
      const route = exact.get(url) ?? wildcard.get(new URL(url).origin);
      if (!route) unrouted.push(url);
      const r = route ?? { url, status: 404, headers: { "content-type": "text/plain" }, body: "Not found" };
      const body = r.body ?? "";
      return { status: r.status, headers: { ...(r.headers ?? {}) }, bodyText: async () => body, bodyBuffer: async () => Buffer.from(body) };
    },
  };
}

const dns: DnsResolver = {
  async resolve() {
    return { status: "ok", addresses: ["93.184.216.34"] };
  },
  async resolveNs(domain) {
    return recorded.ns[domain] ?? [];
  },
};

const rdap: RdapClient = {
  async lookup() {
    return { status: "unsupportedTld" };
  },
};

function cdxKey(url: string): string {
  const u = new URL(url);
  return `${u.hostname.replace(/^www\./, "")}${u.pathname}${u.search}`;
}

function time(ts: string): number {
  return Date.UTC(+ts.slice(0, 4), +ts.slice(4, 6) - 1, +ts.slice(6, 8), +ts.slice(8, 10), +ts.slice(10, 12), +ts.slice(12, 14));
}

const wayback: WaybackClient = {
  async cdxQuery(url: string, o: CdxQueryOptions): Promise<CdxCapture[]> {
    let rows = history.wayback.captures.filter((c) => cdxKey(c.url) === cdxKey(url));
    if (o.statusFilter) rows = rows.filter((c) => o.statusFilter?.includes(c.status));
    const near = o.nearDate?.getTime();
    if (near !== undefined && o.windowDays !== undefined) rows = rows.filter((c) => Math.abs(time(c.timestamp) - near) <= (o.windowDays ?? 0) * 86_400_000);
    if (o.sort === "newest") rows = [...rows].sort((a, b) => b.timestamp.localeCompare(a.timestamp));
    if (o.sort === "closest" && near !== undefined) rows = [...rows].sort((a, b) => Math.abs(time(a.timestamp) - near) - Math.abs(time(b.timestamp) - near));
    return o.limit === undefined ? rows : rows.slice(0, o.limit);
  },
  async fetchCapture(timestamp: string): Promise<CaptureResponse> {
    const body = history.wayback.bodies[timestamp];
    if (!body) throw new Error(`no capture ${timestamp}`);
    return body;
  },
};

// ── The repository ──────────────────────────────────────────────────────────

function treeOf(dir: string): PlanTreeEntry[] {
  const out: PlanTreeEntry[] = [];
  const walk = (d: string) => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else out.push({ path: relative(DEMO, p).split("\\").join("/"), type: "blob", mode: "100644", size: statSync(p).size });
    }
  };
  walk(dir);
  return out;
}

function blameFor(paths: string[]): PrefetchedBlame {
  const failed = new Set(paths.filter((p) => history.blame[p] === undefined));
  return {
    failedFiles: failed,
    async getLinkedAt(file) {
      const b = history.blame[file];
      return b ? new Date(b.date) : null;
    },
    commitFor(file) {
      return history.blame[file]?.oid;
    },
  };
}

// ── The run ─────────────────────────────────────────────────────────────────

const config: ServerConfig = { ok: true, githubToken: "", keys: deriveKeys("e2e-offline-secret-".repeat(3)), demoRepo: "" };
let state: ScanState = initialScanState();
let http: ReturnType<typeof fakeHttp>;

beforeAll(async () => {
  resetWaybackSlotForTesting();
  http = fakeHttp();
  const makePorts = (): Ports => ({
    http,
    dns,
    rdap,
    wayback,
    github: makeMockGitHubClient({ ownerStatuses: recorded.github.owners }),
    blame: { getLinkedAt: async () => null },
  });
  const limiter = () => createRateLimiter(10_000, 600_000);
  const { owner, repo, branch, sha } = history.repo;
  const plan = createPlanHandler({
    config,
    limiter: limiter(),
    budget: createApiBudget(),
    github: {
      getRepo: async () => ({ defaultBranch: branch }),
      getBranchSha: async () => sha,
      getTree: async () => ({ entries: treeOf(DEMO), truncated: false }),
      refreshRateLimit: async () => undefined,
    },
    readFile: async (_ref, path) => readFileSync(join(DEMO, path)),
    blame: async (_ref, paths) => blameFor(paths),
  });
  const check = createCheckHandler({ config, limiter: limiter(), makePorts });
  const seance = createSeanceHandler({ config, limiter: limiter(), makePorts });
  const inProcess = async (url: string, init?: RequestInit): Promise<Response> => {
    const req = new Request(url, init);
    const path = new URL(req.url).pathname;
    if (path === "/api/plan") return plan(req);
    if (path === "/api/check") return check(req);
    if (path === "/api/seance") return seance(req);
    return new Response(null, { status: 404 });
  };
  const dispatch = (e: ScanEvent) => {
    state = scanReducer(state, e);
  };
  await runScan({
    owner,
    repo,
    api: createApiClient(inProcess, "http://web.test"),
    dispatch,
    getState: () => state,
    signal: new AbortController().signal,
  });
}, 120_000);

afterAll(() => {
  resetWaybackSlotForTesting();
});

function keyOf(url: string): string {
  const u = new URL(url);
  const fragment = u.hash === "" ? "" : decodeURIComponent(u.hash.slice(1));
  u.hash = "";
  return `${u.toString()}#${fragment}`;
}

function comparison(url: string) {
  const entry = state.entries.get(keyOf(url));
  if (!entry) throw new Error(`no finding for ${url}`);
  return buildComparison(comparisonInput(state, entry), planView(state));
}

describe("offline end to end over examples/haunted-docs", () => {
  it("finishes and decides every planted link with the verdict it promises", () => {
    expect(state.phase).toBe("done");
    expect(state.pending.size).toBe(0);
    expect(state.unchecked.size).toBe(0);
    expect(state.entries.size).toBe(expected.length);
    for (const link of expected) {
      const e = state.entries.get(keyOf(link.url));
      expect(e?.finding.verdict, link.url).toBe(link.verdict);
    }
    const verdicts = new Set([...state.entries.values()].map((e) => e.finding.verdict));
    expect([...verdicts].sort()).toEqual(["alive", "ghost", "unknown", "vampire", "wanderer", "zombie"]);
  });

  it("shows then and now for a page whose text was replaced, with the passages marked", () => {
    const c = comparison("https://www.ibm.com/developerworks/library/gone-article/");
    expect(c.header.verdict).toBe("zombie");
    expect(c.header.sentence).toBe("README.md line 11 linked this page on 12 March 2019 (commit a19c0de).");
    expect(c.then.kind).toBe("text");
    if (c.then.kind === "text") expect(c.then.text).toContain("build a small command line tool in Java");
    expect(c.now.kind).toBe("text");
    if (c.now.kind === "text") expect(c.now.text).toContain("IBM Developer");
    expect(c.alignment?.status).toBe("aligned");
    if (c.alignment?.status === "aligned") {
      expect(c.alignment.then.some((r) => r.change === "removed")).toBe(true);
      expect(c.alignment.now.some((r) => r.change === "added")).toBe(true);
    }
  });

  it("puts the planted dates on the date line, with the status of the newest capture", () => {
    const c = comparison("https://www.ibm.com/developerworks/library/gone-article/");
    const moments = c.timeline.flatMap((g) => g.moments.map((m) => [g.date, m.label, m.source]));
    expect(moments).toContainEqual(["2019-03-12", "Linked", "git blame, commit a19c0de"]);
    expect(moments).toContainEqual(["2021-06-02", "Last archived (status 301)", "Wayback Machine"]);
    expect(moments.some(([, label]) => label === "Today")).toBe(true);
  });

  it("states what took the place of a gone page, and that no record of it exists", () => {
    const c = comparison("https://github.com/nodejs/node/blob/main/doc/this-page-was-never-here.md");
    expect(c.header.verdict).toBe("ghost");
    expect(c.now.kind).toBe("statement");
    expect(c.now.statement.headline).toBe("Nothing. The server answers 404 Not Found.");
    expect(c.then).toEqual({ kind: "missing", why: "no-record" });
  });

  it("keeps an unreadable page apart from the dead ones", () => {
    const c = comparison("https://www.researchgate.net/");
    expect(c.header.verdict).toBe("unknown");
    expect(c.now.statement.headline.startsWith("Nothing")).toBe(false);
    expect(c.now.statement.headline).toContain("This does not mean it is gone.");
  });

  it("exports valid SARIF 2.1.0 for the decided findings", async () => {
    const repo = (state.plan ?? state.savedPlan)?.repo;
    if (!repo) throw new Error("no plan");
    const { filename, blob } = await buildExport(state.entries, "sarif", repo, async () => new Uint8Array(), { partial: false });
    expect(filename).toBe("necro-octocat-haunted-docs-5e1f0c8.sarif");
    const sarif = JSON.parse(await blob.text()) as {
      version: string;
      $schema: string;
      runs: { tool: { driver: { name: string; rules: unknown[] } }; results: { ruleId: string; level: string; locations: { physicalLocation: { artifactLocation: { uri: string }; region: { startLine: number } } }[] }[] }[];
    };
    expect(sarif.version).toBe("2.1.0");
    expect(sarif.$schema).toMatch(/sarif/);
    expect(sarif.runs).toHaveLength(1);
    const results = sarif.runs[0].results;
    expect(results.length).toBeGreaterThan(0);
    for (const r of results) {
      expect(typeof r.ruleId).toBe("string");
      expect(r.locations[0].physicalLocation.region.startLine).toBeGreaterThan(0);
    }
    const uris = new Set(results.flatMap((r) => r.locations.map((l) => l.physicalLocation.artifactLocation.uri)));
    expect(uris.has("README.md")).toBe(true);
  });

  it("asked nothing outside the recordings for the links themselves", () => {
    const planted = new Set(expected.map((l) => l.url.split("#")[0]));
    expect(http.unrouted.filter((u) => planted.has(u))).toEqual([]);
  });
});
