import { describe, expect, it } from "vitest";
import { REASON_CODE_VERDICT, type ExecutionKind, type ReasonCode, type Verdict } from "@link-necromancer/core";
import { aggregate, EXECUTION_KINDS, type RepoResult } from "../src/aggregate.js";
import { LIMITS, publish } from "../src/publish.js";
import type { CensusInput } from "../src/input.js";

// Seeded generators. Every run uses the same seeds, so failures reproduce.

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const REASONS = Object.keys(REASON_CODE_VERDICT) as ReasonCode[];
const ALNUM = "abcdefghijklmnopqrstuvwxyz0123456789";

function token(r: () => number, len = 10): string {
  let s = "cq";
  for (let i = 0; i < len; i++) s += ALNUM[Math.floor(r() * ALNUM.length)];
  return s;
}

function pick<T>(r: () => number, xs: readonly T[]): T {
  return xs[Math.floor(r() * xs.length)] as T;
}

interface Generated {
  results: RepoResult[];
  slugs: string[];
  owners: string[];
  urls: string[];
  hosts: string[];
}

function genResults(seed: number): Generated {
  const r = rng(seed);
  const out: Generated = { results: [], slugs: [], owners: [], urls: [], hosts: [] };
  const n = Math.floor(r() * 8);
  for (let i = 0; i < n; i++) {
    const owner = token(r);
    const slug = `${owner}/${token(r)}`;
    out.slugs.push(slug);
    out.owners.push(owner);
    if (r() < 0.2) {
      out.results.push({
        slug,
        status: "failed",
        failure: pick(r, ["clone", "timeout", "scan"] as const),
        uniqueUrls: 0,
        checked: 0,
        findings: [],
      });
      continue;
    }
    const findings: RepoResult["findings"] = [];
    const k = Math.floor(r() * 12);
    for (let j = 0; j < k; j++) {
      const reasonCode = pick(r, REASONS);
      const host = `${token(r)}.${pick(r, ["com", "io", "dev"])}`;
      const canonicalUrl = `https://${host}/${token(r, 6)}`;
      out.hosts.push(host);
      out.urls.push(canonicalUrl);
      const runsCode = EXECUTION_KINDS.filter(() => r() < 0.15);
      const history = r();
      findings.push({
        verdict: REASON_CODE_VERDICT[reasonCode],
        reasonCode,
        runsCode,
        ...(history < 0.3 ? { archiveHistory: "never-captured" as const } : history < 0.6 ? { archiveHistory: "captured" as const } : {}),
        ...(reasonCode === "http-404" && r() < 0.5 ? { ownerLookupFailed: true as const } : {}),
        canonicalUrl,
      });
    }
    out.results.push({ slug, status: "ok", uniqueUrls: k + Math.floor(r() * 50), checked: k, findings });
  }
  return out;
}

const RUNS = 200;
const META_INPUT: CensusInput = {
  selectedAt: "2026-12-01",
  method: "Top public GitHub repositories by stars",
  repos: [],
};

function metaFor(g: Generated) {
  return { date: "2026-12-03", engine: "0.0.1", input: { ...META_INPUT, repos: g.slugs } };
}

function collectStrings(value: unknown, keys: string[], strings: string[]): void {
  if (typeof value === "string") strings.push(value);
  else if (Array.isArray(value)) value.forEach((v) => collectStrings(v, keys, strings));
  else if (typeof value === "object" && value !== null) {
    for (const [k, v] of Object.entries(value)) {
      keys.push(k);
      collectStrings(v, keys, strings);
    }
  }
}

const SAMPLE_RESULTS: RepoResult[] = [
  {
    slug: "canaryowner7q/canary-repo-zx",
    status: "ok",
    uniqueUrls: 140,
    checked: 5,
    findings: [
      { verdict: "ghost", reasonCode: "http-404", runsCode: [], archiveHistory: "never-captured", canonicalUrl: "https://canary-host-q7.example/gone" },
      { verdict: "ghost", reasonCode: "http-404", runsCode: [], ownerLookupFailed: true, canonicalUrl: "https://github.com/canary-limited-acct/tool" },
      { verdict: "vampire", reasonCode: "namespace-available", runsCode: ["pipe-to-shell"], canonicalUrl: "https://github.com/canary-missing-acct/tool" },
      { verdict: "unknown", reasonCode: "http-429", runsCode: [], canonicalUrl: "https://canary-busy.example/" },
      { verdict: "alive", reasonCode: "ok", runsCode: ["git-clone"], canonicalUrl: "https://canary-ok.example/" },
    ],
  },
  { slug: "canary-failed-org/broken", status: "failed", failure: "timeout", uniqueUrls: 0, checked: 0, findings: [] },
];

const SAMPLE_META = {
  date: "2026-12-03",
  engine: "0.0.1",
  input: { ...META_INPUT, repos: ["canaryowner7q/canary-repo-zx", "canary-failed-org/broken", "canary-third/never-run"] },
};

describe("aggregate", () => {
  it("counts the sample results", () => {
    const t = aggregate(SAMPLE_RESULTS);
    expect(t.scanned).toBe(1);
    expect(t.failed).toBe(1);
    expect(t.uniqueUrlsSeen).toBe(140);
    expect(t.checked).toBe(5);
    expect(t.dead).toBe(3);
    expect(t.byVerdict).toEqual({ vampire: 1, ghost: 2, zombie: 0, wanderer: 0, alive: 1, unknown: 1 });
    expect(t.byReason["http-404"]).toBe(2);
    expect(t.byReason["namespace-available"]).toBe(1);
    expect(t.byReason["http-429"]).toBe(1);
    expect(t.byReason.ok).toBe(1);
    expect(t.runsCode).toEqual({
      checked: 2,
      dead: 1,
      byKind: { "pipe-to-shell": 1, "git-clone": 1, "package-install": 0, "script-src": 0, "workflow-uses": 0 },
    });
    expect(t.neverCaptured).toBe(1);
    expect(t.ownerLookupFailed).toBe(1);
    expect(t.reposWithDead).toBe(1);
    expect(t.reposWithVampire).toBe(1);
  });

  it("counts a failed owner lookup only on a GitHub link that answered 404 or 410", () => {
    const slug = "canaryowner7q/canary-repo-zx";
    const finding = (over: Partial<RepoResult["findings"][number]>): RepoResult["findings"][number] => ({
      verdict: "ghost",
      reasonCode: "http-404",
      runsCode: [],
      ownerLookupFailed: true,
      canonicalUrl: "https://github.com/canary-acct/x",
      ...over,
    });
    const t = aggregate([
      {
        slug,
        status: "ok",
        uniqueUrls: 3,
        checked: 3,
        findings: [
          finding({}),
          finding({ reasonCode: "http-410" }),
          { verdict: "ghost", reasonCode: "http-404", runsCode: [], canonicalUrl: "https://github.com/canary-acct/y" },
        ],
      },
    ]);
    expect(t.ownerLookupFailed).toBe(2);
    expect(aggregate([]).ownerLookupFailed).toBe(0);
    let message = "";
    try {
      aggregate([{ slug, status: "ok", uniqueUrls: 1, checked: 1, findings: [finding({ verdict: "alive", reasonCode: "ok" })] }]);
    } catch (err) {
      message = err instanceof Error ? err.message : String(err);
    }
    expect(message).toContain("owner lookup");
    expect(message).not.toContain("canary");
  });

  it("zero-fills every reason code and execution kind", () => {
    const t = aggregate([]);
    expect(Object.keys(t.byReason).sort()).toEqual([...REASONS].sort());
    expect(Object.keys(t.runsCode.byKind).sort()).toEqual([...EXECUTION_KINDS].sort());
    expect(t.dead).toBe(0);
  });

  it("lists every ExecutionKind", () => {
    const all: Record<ExecutionKind, true> = {
      "pipe-to-shell": true,
      "git-clone": true,
      "package-install": true,
      "script-src": true,
      "workflow-uses": true,
    };
    expect([...EXECUTION_KINDS].sort()).toEqual(Object.keys(all).sort());
  });

  it("rejects bad results without naming the repository", () => {
    const slug = "canaryowner7q/canary-repo-zx";
    const bad: RepoResult[][] = [
      [SAMPLE_RESULTS[0] as RepoResult, { ...(SAMPLE_RESULTS[0] as RepoResult) }],
      [{ slug, status: "ok", uniqueUrls: 1, checked: 1, findings: [{ verdict: "dead" as Verdict, reasonCode: "ok", runsCode: [], canonicalUrl: "https://canary-host-q7.example/" }] }],
      [{ slug, status: "ok", uniqueUrls: 1, checked: 1, findings: [{ verdict: "alive", reasonCode: "nope" as ReasonCode, runsCode: [], canonicalUrl: "https://canary-host-q7.example/" }] }],
      [{ slug, status: "ok", uniqueUrls: 1, checked: 1, findings: [{ verdict: "alive", reasonCode: "ok", runsCode: ["eval" as ExecutionKind], canonicalUrl: "https://canary-host-q7.example/" }] }],
      [{ slug, status: "ok", uniqueUrls: -1, checked: 0, findings: [] }],
    ];
    for (const results of bad) {
      let message = "";
      try {
        aggregate(results);
      } catch (err) {
        message = String(err instanceof Error ? `${err.message}\n${err.stack ?? ""}` : err);
      }
      expect(message).not.toBe("");
      expect(message).not.toContain("canary");
    }
  });
});

describe("publish", () => {
  const { json, markdown } = publish(aggregate(SAMPLE_RESULTS), SAMPLE_META);
  const doc = JSON.parse(json) as Record<string, unknown>;

  it("writes sorted keys, 2-space indent, LF and a final newline", () => {
    expect(json.endsWith("}\n")).toBe(true);
    expect(json).not.toContain("\r");
    expect(json).toBe(`${JSON.stringify(doc, sortedReplacer, 2)}\n`);
    expect(markdown).not.toContain("\r");
    expect(markdown.endsWith("\n")).toBe(true);
  });

  it("holds every methodology, sample and limit field", () => {
    expect(doc).toEqual({
      censusVersion: 1,
      date: "2026-12-03",
      engineVersion: "0.0.1",
      sample: { method: META_INPUT.method, selectedAt: "2026-12-01", repos: 3, scanned: 1, failed: 1 },
      methodology: {
        maxUrlsPerRepo: 100,
        sampling: "lowest SHA-256 of repo and URL",
        driftMeasured: false,
        historyChecked: true,
      },
      totals: expect.objectContaining({ uniqueUrlsSeen: 140, checked: 5, dead: 3, neverCaptured: 1, ownerLookupFailed: 1 }),
      limits: [...LIMITS],
    });
    expect(LIMITS).toEqual([
      "Shallow clones: drift and re-registration are not measured.",
      "At most 100 links per repository were checked.",
      "Unknown means the site blocked or did not answer, and is not counted as dead.",
      "A missing Wayback capture does not prove a page never existed.",
      "One network location and one date were used.",
      "Popular GitHub repositories are not representative of all repositories.",
      "`namespace-available` is unverified.",
    ]);
  });

  it("names no repository, account, URL or host from the results", () => {
    for (const out of [json, markdown]) {
      expect(out).not.toContain("canary");
      expect(out).not.toContain("github.com");
    }
  });

  it("states the limits and the sample in the Markdown", () => {
    for (const limit of LIMITS) expect(markdown).toContain(`- ${limit}\n`);
    expect(markdown).toContain("2026-12-01");
    expect(markdown).toContain("0.0.1");
    expect(markdown).toContain("No record that this page ever existed");
    expect(markdown).toContain("| GitHub links whose owner could not be looked up (namespace-available not checked) | 1 |\n");
  });

  it("uses the same numbers in the Markdown as in the JSON", () => {
    for (let seed = 1; seed <= 50; seed++) {
      const g = genResults(seed);
      const out = publish(aggregate(g.results), metaFor(g));
      const parsed = JSON.parse(out.json) as PublishedDoc;
      expect(markdownNumbers(out.markdown)).toEqual(expectedRows(parsed));
    }
  });

  it("rejects a method that names a repository, a bad date and a bad engine version", () => {
    const totals = aggregate(SAMPLE_RESULTS);
    const named = { ...SAMPLE_META, input: { ...SAMPLE_META.input, method: "e.g. canary-third/never-run" } };
    expect(() => publish(totals, named)).toThrow();
    expect(() => publish(totals, { ...SAMPLE_META, date: "3 Dec" })).toThrow();
    expect(() => publish(totals, { ...SAMPLE_META, engine: "1.0 <script>" })).toThrow();
  });

  it("rejects totals that are not whole non-negative numbers", () => {
    const totals = aggregate(SAMPLE_RESULTS);
    expect(() => publish({ ...totals, dead: 1.5 }, SAMPLE_META)).toThrow();
    expect(() => publish({ ...totals, checked: -1 }, SAMPLE_META)).toThrow();
  });
});

describe("property 12: census privacy", () => {
  it(`publishes nothing from the results except numbers (${RUNS} seeded runs)`, () => {
    const allowedStrings = new Set<string>([...LIMITS, "lowest SHA-256 of repo and URL"]);
    for (let seed = 1; seed <= RUNS; seed++) {
      const g = genResults(seed);
      const meta = metaFor(g);
      const { json, markdown } = publish(aggregate(g.results), meta);
      const keys: string[] = [];
      const strings: string[] = [];
      collectStrings(JSON.parse(json), keys, strings);
      for (const s of strings) {
        const ok = allowedStrings.has(s) || [meta.date, meta.engine, meta.input.method, meta.input.selectedAt].includes(s);
        expect(ok, `unexpected string ${JSON.stringify(s)}`).toBe(true);
      }
      for (const k of keys) expect(ALLOWED_KEYS.has(k), `unexpected key ${k}`).toBe(true);
      for (const needle of [...g.slugs, ...g.owners, ...g.urls, ...g.hosts]) {
        expect(json).not.toContain(needle);
        expect(markdown).not.toContain(needle);
      }
    }
  });
});

describe("property 13: unknown is not dead", () => {
  it(`dead is vampire + ghost + zombie and unknown is only counted as unknown (${RUNS} seeded runs)`, () => {
    for (let seed = 1; seed <= RUNS; seed++) {
      const g = genResults(seed);
      const t = aggregate(g.results);
      expect(t.dead).toBe(t.byVerdict.vampire + t.byVerdict.ghost + t.byVerdict.zombie);
      const ok = g.results.filter((r) => r.status === "ok");
      const all = ok.flatMap((r) => r.findings);
      expect(t.byVerdict.unknown).toBe(all.filter((f) => f.verdict === "unknown").length);
      const withoutUnknown = aggregate(
        g.results.map((r) => ({ ...r, findings: r.findings.filter((f) => f.verdict !== "unknown") })),
      );
      expect(withoutUnknown.dead).toBe(t.dead);
      expect(withoutUnknown.reposWithDead).toBe(t.reposWithDead);
      expect(withoutUnknown.runsCode.dead).toBe(t.runsCode.dead);
      const sum = Object.values(t.byVerdict).reduce((a, b) => a + b, 0);
      expect(sum).toBe(all.length);
    }
  });
});

function sortedReplacer(_key: string, value: unknown): unknown {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  }
  return value;
}

const ALLOWED_KEYS = new Set<string>([
  "censusVersion", "date", "engineVersion", "sample", "method", "selectedAt", "repos", "scanned", "failed",
  "methodology", "maxUrlsPerRepo", "sampling", "driftMeasured", "historyChecked",
  "totals", "uniqueUrlsSeen", "checked", "dead", "byVerdict", "byReason", "runsCode", "byKind",
  "neverCaptured", "ownerLookupFailed", "reposWithDead", "reposWithVampire", "limits",
  "vampire", "ghost", "zombie", "wanderer", "alive", "unknown",
  ...REASONS, ...EXECUTION_KINDS,
]);

interface PublishedDoc {
  sample: { repos: number; scanned: number; failed: number };
  totals: {
    uniqueUrlsSeen: number;
    checked: number;
    dead: number;
    byVerdict: Record<Verdict, number>;
    runsCode: { checked: number; dead: number };
    neverCaptured: number;
    ownerLookupFailed: number;
    reposWithDead: number;
    reposWithVampire: number;
  };
}

/** The table rows the Markdown must show, read from the JSON. */
function expectedRows(d: PublishedDoc): Record<string, number> {
  const t = d.totals;
  return {
    "Repositories in the sample": d.sample.repos,
    "Repositories scanned": d.sample.scanned,
    "Repositories that failed to clone or scan": d.sample.failed,
    "Unique links seen": t.uniqueUrlsSeen,
    "Links checked": t.checked,
    "Dead (vampire, ghost or zombie)": t.dead,
    "Vampire": t.byVerdict.vampire,
    "Ghost": t.byVerdict.ghost,
    "Zombie": t.byVerdict.zombie,
    "Wanderer": t.byVerdict.wanderer,
    "Alive": t.byVerdict.alive,
    "Unknown (blocked or no answer; not counted as dead)": t.byVerdict.unknown,
    "No record that this page ever existed (no Wayback capture)": t.neverCaptured,
    "GitHub links whose owner could not be looked up (namespace-available not checked)": t.ownerLookupFailed,
    "Links that run code, checked": t.runsCode.checked,
    "Links that run code, dead": t.runsCode.dead,
    "Repositories with a dead link": t.reposWithDead,
    "Repositories with a vampire link": t.reposWithVampire,
  };
}

function markdownNumbers(md: string): Record<string, number> {
  const rows: Record<string, number> = {};
  for (const line of md.split("\n")) {
    const m = /^\| (.+) \| (\d+) \|$/.exec(line);
    if (m) rows[m[1] as string] = Number(m[2]);
  }
  return rows;
}
