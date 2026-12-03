import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PlanResponse } from "../../lib/api-types";
import { LIMITS } from "../../lib/config";
import { createApiBudget, type ApiBudget } from "../../lib/ports/api-fetch";
import type { BlameRef, PrefetchedBlame } from "../../lib/ports/blame";
import { repoNotFound, type GitHubPlanApi, type PlanTreeEntry } from "../../lib/ports/github-plan";
import { RawReadError, type RawRef } from "../../lib/ports/raw";
import { createRateLimiter } from "../../lib/rate-limit";
import { verifyTag, verifyToken } from "../../lib/scan-token";
import { loadServerConfig } from "../../lib/server-config";
import { createPlanHandler, isScannablePath, selectFiles, type PlanDeps } from "../../lib/server/plan";

const REPO_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../../../../fixtures/web/plan/repo");
const SHA = "0123456789abcdef0123456789abcdef01234567";
const NOW = Date.parse("2025-12-01T12:00:00Z");
const ENV = {
  NECRO_SERVER_SECRET: "s".repeat(48),
  GITHUB_TOKEN: "ghp_planTestToken0000000000000000000000",
  NEXT_PUBLIC_DEMO_REPO: "octocat/haunted-docs",
};
const CONFIG = loadServerConfig(ENV);
if (!CONFIG.ok) throw new Error("test config must be ok");
const KEYS = CONFIG.keys;

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    return statSync(full).isDirectory() ? walk(full) : [relative(REPO_DIR, full).split("\\").join("/")];
  });
}

function fixtureFiles(): Map<string, Buffer> {
  return new Map(walk(REPO_DIR).map((p) => [p, readFileSync(join(REPO_DIR, p))]));
}

function treeOf(files: Map<string, Buffer>, extra: PlanTreeEntry[] = []): PlanTreeEntry[] {
  return [
    ...[...files].map(([path, bytes]): PlanTreeEntry => ({ path, type: "blob", mode: "100644", size: bytes.length })),
    ...extra,
  ];
}

/** Dates per file: line n of a file was written n days into 2019, except docs/guide.md, n days into June 2018. */
function dateFor(file: string, line: number): Date {
  return new Date(file === "docs/guide.md" ? Date.UTC(2018, 5, line) : Date.UTC(2019, 0, line));
}

function oidFor(file: string, line: number): string {
  return `${file.length.toString(16)}${line.toString(16)}`.padEnd(40, "a");
}

interface Harness {
  deps: PlanDeps;
  budget: ApiBudget;
  reads: string[];
  blamed: string[][];
  githubCalls: string[];
}

function harness(
  options: {
    files?: Map<string, Buffer>;
    tree?: PlanTreeEntry[];
    truncated?: boolean;
    github?: Partial<GitHubPlanApi>;
    failBlame?: string[];
    blame?: (ref: BlameRef, paths: string[], signal: AbortSignal) => Promise<PrefetchedBlame>;
    budget?: ApiBudget;
    limiter?: PlanDeps["limiter"];
    readFile?: PlanDeps["readFile"];
  } = {},
): Harness {
  const files = options.files ?? fixtureFiles();
  const tree = options.tree ?? treeOf(files);
  const reads: string[] = [];
  const blamed: string[][] = [];
  const githubCalls: string[] = [];
  const budget = options.budget ?? createApiBudget({ now: () => NOW });
  const github: GitHubPlanApi = {
    async getRepo(owner, repo) {
      githubCalls.push(`repo ${owner}/${repo}`);
      return { defaultBranch: "main" };
    },
    async getBranchSha(_o, _r, branch) {
      githubCalls.push(`branch ${branch}`);
      return SHA;
    },
    async getTree(_o, _r, sha) {
      githubCalls.push(`tree ${sha}`);
      return { entries: tree, truncated: options.truncated ?? false };
    },
    async refreshRateLimit() {
      githubCalls.push("rate_limit");
      budget.record("core", 4000, NOW / 1000 + 600);
      budget.record("graphql", 4000, NOW / 1000 + 600);
    },
    ...options.github,
  };
  const failBlame = new Set(options.failBlame ?? []);
  const deps: PlanDeps = {
    config: CONFIG,
    limiter: options.limiter ?? createRateLimiter(1000, 600_000),
    budget,
    github,
    readFile:
      options.readFile ??
      (async (ref: RawRef, path: string, maxBytes: number) => {
        expect(ref).toEqual({ owner: "octocat", repo: "haunted-docs", sha: SHA });
        reads.push(path);
        const bytes = files.get(path);
        if (bytes === undefined) throw new RawReadError("not-found", "missing", 404);
        if (bytes.length > maxBytes) throw new RawReadError("too-large", "too large");
        return bytes;
      }),
    blame:
      options.blame ??
      (async (ref, paths) => {
        expect(ref).toEqual({ owner: "octocat", repo: "haunted-docs", sha: SHA });
        blamed.push([...paths]);
        const failed = new Set(paths.filter((p) => failBlame.has(p)));
        return {
          failedFiles: failed,
          async getLinkedAt(file, line) {
            return failed.has(file) || !paths.includes(file) ? null : dateFor(file, line);
          },
          commitFor(file, line) {
            return failed.has(file) || !paths.includes(file) ? undefined : oidFor(file, line);
          },
        };
      }),
    now: () => NOW,
    newScanId: () => "scan-id-0001",
  };
  return { deps, budget, reads, blamed, githubCalls };
}

function planRequest(body: unknown = { repoUrl: "https://github.com/octocat/haunted-docs" }, init: RequestInit = {}): Request {
  return new Request("https://necro.example/api/plan", {
    method: "POST",
    headers: { "content-type": "application/json", "x-real-ip": "203.0.113.9", ...(init.headers ?? {}) },
    body: typeof body === "string" ? body : JSON.stringify(body),
    ...(init.signal ? { signal: init.signal } : {}),
  });
}

async function plan(h: Harness, req: Request = planRequest()): Promise<{ status: number; body: PlanResponse; res: Response }> {
  const res = await createPlanHandler(h.deps)(req);
  return { status: res.status, body: (await res.json()) as PlanResponse, res };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("POST /api/plan: happy path", () => {
  it("pins the default branch commit and answers with no-store JSON", async () => {
    const h = harness();
    const { status, body, res } = await plan(h);
    expect(status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(body.repo).toEqual({ owner: "octocat", repo: "haunted-docs", ref: "main", commitSha: SHA });
    expect(h.githubCalls).toEqual(["rate_limit", "repo octocat/haunted-docs", "branch main", `tree ${SHA}`]);
    expect(body.lock).toBe("absent");
    expect(body.limits).toEqual({
      filesOverCap: 0,
      filesTooLarge: 0,
      targetsOverCap: 0,
      occurrencesOverCap: 0,
      filesWithoutBlame: 0,
      treeTruncated: false,
    });
  });

  it("lists files README first, then Markdown, HTML, package.json and other text", async () => {
    const { body } = await plan(harness());
    expect(body.files).toEqual([
      { path: "README.md", occurrences: 3 },
      { path: "docs/guide.md", occurrences: 2 },
      { path: "docs/index.html", occurrences: 1 },
      { path: "package.json", occurrences: 1 },
      { path: "notes.txt", occurrences: 0 },
    ]);
  });

  it("never reads the repository's necromancer.config.json", async () => {
    const h = harness();
    const { body } = await plan(h);
    expect(h.reads).not.toContain("necromancer.config.json");
    expect(body.files.map((f) => f.path)).not.toContain("necromancer.config.json");
    // Its ignore-everything rule was not applied.
    expect(body.targets.length).toBeGreaterThan(0);
  });

  it("asks blame only for files that contain a URL", async () => {
    const h = harness();
    await plan(h);
    expect(h.blamed).toEqual([["README.md", "docs/guide.md", "docs/index.html", "package.json"]]);
  });

  it("returns occurrences with blame dates and the blamed commit per file:line", async () => {
    const { body } = await plan(harness());
    expect(body.occurrences).toHaveLength(7);
    const readme = body.occurrences.filter((o) => o.file === "README.md");
    expect(readme.map((o) => [o.line, o.url, o.linkedAt])).toEqual([
      [3, "https://old-docs.example.com/guide", "2019-01-03T00:00:00.000Z"],
      [4, "https://docs.example.org/api#auth", "2019-01-04T00:00:00.000Z"],
      [6, "https://old-docs.example.com/guide", "2019-01-06T00:00:00.000Z"],
    ]);
    const lines = body.occurrences.map((o) => `${o.file}:${o.line}`);
    expect(Object.keys(body.commits).sort()).toEqual([...new Set(lines)].sort());
    expect(body.commits["README.md:3"]).toBe(oidFor("README.md", 3));
    expect(body.commits["docs/guide.md:4"]).toBe(oidFor("docs/guide.md", 4));
  });

  it("builds one target per finding key with its earliest linkedAt, host key and a tag that verifies", async () => {
    const { body } = await plan(harness());
    const byKey = new Map(body.targets.map((t) => [t.key, t]));
    expect([...byKey.keys()]).toEqual([
      "https://old-docs.example.com/guide#",
      "https://docs.example.org/api#auth",
      "https://blog.example.net/2019/launch#",
      "https://www.example.com/project#",
      "https://haunted.example.org/#",
    ]);
    const auth = byKey.get("https://docs.example.org/api#auth");
    // README.md line 4 (2019-01-04) and docs/guide.md line 3 (2018-06-03): the earliest wins.
    expect(auth?.linkedAt).toBe("2018-06-03T00:00:00.000Z");
    expect(auth?.url).toBe("https://docs.example.org/api#auth");
    expect(auth?.hostKey).toBe("example.org");
    expect(byKey.get("https://www.example.com/project#")?.hostKey).toBe("example.com");
    expect(byKey.get("https://haunted.example.org/#")?.hostKey).toBe("example.org");

    const token = verifyToken(body.scanToken, KEYS.token, NOW);
    expect(token).toEqual({ v: 1, sid: "scan-id-0001", o: "octocat", r: "haunted-docs", sha: SHA, exp: NOW + LIMITS.tokenTtlMs });
    expect(body.expiresAt).toBe(new Date(NOW + LIMITS.tokenTtlMs).toISOString());
    for (const t of body.targets) {
      expect(verifyTag("scan-id-0001", t.key, t.url, t.linkedAt, t.tag, KEYS.tag)).toBe(true);
      expect(verifyTag("scan-id-0001", t.key, t.url, undefined, t.tag, KEYS.tag)).toBe(false);
    }
  });

  it("leaves linkedAt and commits undefined for files whose blame failed and counts them", async () => {
    const { body } = await plan(harness({ failBlame: ["README.md"] }));
    expect(body.limits.filesWithoutBlame).toBe(1);
    const readme = body.occurrences.filter((o) => o.file === "README.md");
    expect(readme.every((o) => o.linkedAt === undefined)).toBe(true);
    expect(Object.keys(body.commits).some((k) => k.startsWith("README.md:"))).toBe(false);
    expect(body.targets.find((t) => t.key === "https://old-docs.example.com/guide#")?.linkedAt).toBeUndefined();
  });

  it("treats an invalid blame date as unknown", async () => {
    const h = harness({
      blame: async () => ({
        failedFiles: new Set<string>(),
        getLinkedAt: async () => new Date(Number.NaN),
        commitFor: () => undefined,
      }),
    });
    const { status, body } = await plan(h);
    expect(status).toBe(200);
    expect(body.occurrences.every((o) => o.linkedAt === undefined)).toBe(true);
    expect(body.targets.every((t) => t.linkedAt === undefined)).toBe(true);
  });

  it("passes the tree's truncated flag through", async () => {
    const { body } = await plan(harness({ truncated: true }));
    expect(body.limits.treeTruncated).toBe(true);
  });

  it("accepts the other URL forms of Requirement 1.4", async () => {
    const h = harness();
    const { status } = await plan(h, planRequest({ repoUrl: "http://www.github.com/octocat/haunted-docs/tree/main/docs" }));
    expect(status).toBe(200);
    expect(h.githubCalls).toContain("repo octocat/haunted-docs");
  });
});

describe("POST /api/plan: repository errors", () => {
  it("answers 404 repo-not-found for a private or missing repository", async () => {
    const h = harness({
      github: {
        async getRepo() {
          throw repoNotFound();
        },
      },
    });
    const res = await createPlanHandler(h.deps)(planRequest());
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ code: "repo-not-found", message: "Repository not found or not public" });
  });

  it("answers 400 invalid-repo-url without calling GitHub", async () => {
    const h = harness();
    for (const repoUrl of ["https://gitlab.com/octocat/x", "https://github.com/octocat", 42]) {
      const res = await createPlanHandler(h.deps)(planRequest({ repoUrl }));
      expect(res.status).toBe(400);
      expect(((await res.json()) as { code: string }).code).toBe("invalid-repo-url");
    }
    expect(h.githubCalls).toEqual([]);
  });

  it("does not echo a long submitted value", async () => {
    const h = harness();
    const res = await createPlanHandler(h.deps)(planRequest({ repoUrl: `https://evil.example/${"a".repeat(1500)}` }));
    const text = await res.text();
    expect(text).not.toContain("a".repeat(201));
  });
});

describe("POST /api/plan: file selection", () => {
  it("accepts the scannable extensions and package.json only", () => {
    for (const p of ["a.md", "b/c.MDX", "x.markdown", "i.html", "i.HTM", "n.txt", "r.rst", "d.adoc", "sub/package.json"]) {
      expect(isScannablePath(p)).toBe(true);
    }
    for (const p of ["necromancer.config.json", "a.json", "x.js", "Makefile", "node_modules/a/README.md", "a/node_modules/b.md", "package.json.bak"]) {
      expect(isScannablePath(p)).toBe(false);
    }
  });

  it("skips symlinks, submodules, trees and files over 1 MB, and counts the large ones", () => {
    const entries: PlanTreeEntry[] = [
      { path: "docs", type: "tree", mode: "040000" },
      { path: "link.md", type: "blob", mode: "120000", size: 9 },
      { path: "vendor", type: "commit", mode: "160000" },
      { path: "big.md", type: "blob", mode: "100644", size: LIMITS.maxFileBytes + 1 },
      { path: "edge.md", type: "blob", mode: "100644", size: LIMITS.maxFileBytes },
    ];
    const s = selectFiles(entries);
    expect(s.files.map((f) => f.path)).toEqual(["edge.md"]);
    expect(s.filesTooLarge).toBe(1);
    expect(s.filesOverCap).toBe(0);
  });

  it("orders README first, then Markdown, HTML, package.json and other text, each by path", () => {
    const paths = ["z.txt", "b.html", "package.json", "docs/README.md", "a.md", "README.md", "a.rst", "c/package.json", "a.htm", "readme.txt"];
    const s = selectFiles(paths.map((path) => ({ path, type: "blob", mode: "100644", size: 10 })));
    expect(s.files.map((f) => f.path)).toEqual([
      "README.md",
      "docs/README.md",
      "readme.txt",
      "a.md",
      "a.htm",
      "b.html",
      "c/package.json",
      "package.json",
      "a.rst",
      "z.txt",
    ]);
  });

  it("plans only the first 300 files and reports the number left out", () => {
    const entries = Array.from({ length: 310 }, (_, i): PlanTreeEntry => ({
      path: `docs/p${String(i).padStart(3, "0")}.md`,
      type: "blob",
      mode: "100644",
      size: 10,
    }));
    const s = selectFiles(entries);
    expect(s.files).toHaveLength(300);
    expect(s.files[299].path).toBe("docs/p299.md");
    expect(s.filesOverCap).toBe(10);
  });

  it("stops adding files past 30 MB in total", () => {
    const entries = Array.from({ length: 40 }, (_, i): PlanTreeEntry => ({
      path: `f${String(i).padStart(2, "0")}.md`,
      type: "blob",
      mode: "100644",
      size: 1_000_000,
    }));
    const s = selectFiles(entries);
    expect(s.files).toHaveLength(31);
    expect(s.filesOverCap).toBe(9);
  });

  it("reads at most 8 files at a time and only the selected ones", async () => {
    const files = new Map(Array.from({ length: 30 }, (_, i) => [`d/f${String(i).padStart(2, "0")}.md`, Buffer.from(`x https://e${i}.example/\n`)]));
    let active = 0;
    let max = 0;
    const read: string[] = [];
    const h = harness({
      files,
      tree: [...treeOf(files), { path: "big.md", type: "blob", mode: "100644", size: 2_000_000 }],
      readFile: async (_ref, path) => {
        read.push(path);
        active++;
        max = Math.max(max, active);
        await new Promise((r) => setTimeout(r, 2));
        active--;
        return files.get(path) ?? Buffer.alloc(0);
      },
    });
    const { body } = await plan(h);
    expect(max).toBeLessThanOrEqual(8);
    expect(read).not.toContain("big.md");
    expect(body.limits.filesTooLarge).toBe(1);
    expect(body.files.map((f) => f.path)).toEqual([...files.keys()]);
  });

  it("counts a file the raw server refuses as too large", async () => {
    const files = fixtureFiles();
    const h = harness({
      files,
      readFile: async (_ref, path) => {
        if (path === "docs/guide.md") throw new RawReadError("too-large", "too large");
        return files.get(path) ?? Buffer.alloc(0);
      },
    });
    const { body } = await plan(h);
    expect(body.limits.filesTooLarge).toBe(1);
    expect(body.files.map((f) => f.path)).not.toContain("docs/guide.md");
  });
});

describe("POST /api/plan: target and occurrence caps", () => {
  it("keeps the first 1,000 unique targets in file order and reports the rest", async () => {
    const a = Array.from({ length: 600 }, (_, i) => `https://a${i}.example/`).join("\n");
    const b = Array.from({ length: 600 }, (_, i) => `https://b${i}.example/`).join("\n");
    const files = new Map([
      ["a.md", Buffer.from(a)],
      ["b.md", Buffer.from(b)],
    ]);
    const { body, status } = await plan(harness({ files }));
    expect(status, JSON.stringify(body)).toBe(200);
    expect(body.targets).toHaveLength(1000);
    expect(body.limits.targetsOverCap).toBe(200);
    expect(body.targets[999].url).toBe("https://b399.example/");
    expect(body.occurrences).toHaveLength(1000);
    expect(new Set(body.occurrences.map((o) => o.url)).has("https://b400.example/")).toBe(false);
  }, 30_000);

  it("caps occurrences at 5,000 and keeps at least one per target", async () => {
    const many = Array.from({ length: 5200 }, () => "https://same.example/page").join("\n");
    const files = new Map([
      ["a.md", Buffer.from(many)],
      ["b.md", Buffer.from("https://late.example/x\n")],
    ]);
    const { body } = await plan(harness({ files }));
    expect(body.occurrences).toHaveLength(5000);
    expect(body.limits.occurrencesOverCap).toBe(201);
    expect(body.occurrences.some((o) => o.url === "https://late.example/x")).toBe(true);
    expect(body.files).toEqual([
      { path: "a.md", occurrences: 4999 },
      { path: "b.md", occurrences: 1 },
    ]);
  }, 30_000);
});

describe("POST /api/plan: limits and guards", () => {
  it("answers 503 github-budget with Retry-After when the budget is under the reserve", async () => {
    const budget = createApiBudget({ now: () => NOW });
    budget.record("core", 4000, NOW / 1000 + 900);
    budget.record("graphql", 499, NOW / 1000 + 120);
    const h = harness({ budget });
    const res = await createPlanHandler(h.deps)(planRequest());
    expect(res.status).toBe(503);
    expect(res.headers.get("retry-after")).toBe("120");
    expect(((await res.json()) as { code: string }).code).toBe("github-budget");
    expect(h.githubCalls).toEqual([]);
  });

  it("refreshes the budget only when it is older than 60 s", async () => {
    const budget = createApiBudget({ now: () => NOW });
    budget.record("core", 4000, NOW / 1000 + 900);
    budget.record("graphql", 4000, NOW / 1000 + 900);
    const h = harness({ budget });
    await plan(h);
    expect(h.githubCalls).not.toContain("rate_limit");
  });

  it("accepts 3 scans per IP per 10 minutes and answers 429 with Retry-After after that", async () => {
    const h = harness({ limiter: createRateLimiter(...LIMITS.rate.plan, { now: () => NOW }) });
    const handler = createPlanHandler(h.deps);
    for (let i = 0; i < 3; i++) expect((await handler(planRequest())).status).toBe(200);
    const res = await handler(planRequest());
    expect(res.status).toBe(429);
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
    // Another address still gets through.
    expect((await handler(planRequest(undefined, { headers: { "x-real-ip": "198.51.100.1" } }))).status).toBe(200);
  });

  it("rejects a body over 2 KB with 400", async () => {
    const h = harness();
    const res = await createPlanHandler(h.deps)(planRequest({ repoUrl: "https://github.com/octocat/haunted-docs", pad: "x".repeat(2100) }));
    expect(res.status).toBe(400);
    expect(h.githubCalls).toEqual([]);
  });

  it("rejects other methods, non-JSON bodies and foreign origins", async () => {
    const handler = createPlanHandler(harness().deps);
    expect((await handler(new Request("https://necro.example/api/plan", { method: "GET" }))).status).toBe(405);
    expect(
      (await handler(new Request("https://necro.example/api/plan", { method: "POST", headers: { "content-type": "text/plain" }, body: "x" }))).status,
    ).toBe(415);
    expect((await handler(planRequest(undefined, { headers: { origin: "https://evil.example" } }))).status).toBe(403);
  });

  it("answers 503 misconfigured when the secret is missing", async () => {
    const h = harness();
    const res = await createPlanHandler({ ...h.deps, config: loadServerConfig({ GITHUB_TOKEN: "x" }) })(planRequest());
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({
      code: "misconfigured",
      message: "Scans are off: this server has no NECRO_SERVER_SECRET set. See apps/web/README.md.",
    });
    expect(h.githubCalls).toEqual([]);
  });

  it("answers 504 plan-timeout when planning passes 150 s", async () => {
    vi.useFakeTimers();
    const h = harness({
      github: {
        getTree: (_o, _r, _s, signal) =>
          new Promise((_resolve, reject) => {
            signal?.addEventListener("abort", () => reject(new Error("aborted")));
          }),
      },
    });
    const pending = createPlanHandler(h.deps)(planRequest());
    await vi.advanceTimersByTimeAsync(LIMITS.planDeadlineMs + 1);
    const res = await pending;
    expect(res.status).toBe(504);
    expect(((await res.json()) as { code: string }).code).toBe("plan-timeout");
  });

  it("maps an unexpected failure to a bare 500 without details", async () => {
    const h = harness({
      github: {
        async getBranchSha() {
          throw new Error(`boom ${ENV.GITHUB_TOKEN}`);
        },
      },
    });
    const res = await createPlanHandler(h.deps)(planRequest());
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(text).not.toContain("boom");
    expect(text).not.toContain(ENV.GITHUB_TOKEN);
  });
});
