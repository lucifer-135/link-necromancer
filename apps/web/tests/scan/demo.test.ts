import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CheckEvent, PlanResponse, RecallResponse } from "../../lib/api-types";
import { ApiError, type ScanApi } from "../../lib/scan/api-client";
import { runScan } from "../../lib/scan/controller";
import { createDemoHooks, isDemoRepo, loadFeatured, savedLine, toSavedData, validateSavedScan, type SavedScan } from "../../lib/scan/demo";
import { initialScanState, scanReducer, type Entry, type ScanEvent, type ScanState } from "../../lib/scan/state";
import { DEMO_SOURCE, demoPaths, main as saveDemo, parseBlame, parseLsTree, pickFeatured, type RunGit } from "../../scripts/save-demo";
import { findingKey } from "../../lib/wire";

const webDir = join(dirname(fileURLToPath(import.meta.url)), "../..");
const raw = (): unknown => JSON.parse(readFileSync(join(webDir, "demo/saved-scan.json"), "utf8"));
const saved = (): SavedScan => validateSavedScan(raw());

afterEach(() => {
  vi.useRealTimers();
});

describe("validateSavedScan", () => {
  it("accepts the committed saved result", () => {
    const s = saved();
    expect(s.kind).toBe("saved-scan");
    expect(s.v).toBe(2);
    expect(s.findings.length).toBeGreaterThan(0);
  });

  const drops: [string, (x: Record<string, unknown>) => void][] = [
    ["kind", (x) => delete x.kind],
    ["v", (x) => delete x.v],
    ["savedAt", (x) => delete x.savedAt],
    ["featuredKey", (x) => delete x.featuredKey],
    ["plan", (x) => delete x.plan],
    ["findings", (x) => delete x.findings],
    ["recalls", (x) => delete x.recalls],
    ["plan.repo", (x) => delete (x.plan as Record<string, unknown>).repo],
    ["plan.occurrences", (x) => delete (x.plan as Record<string, unknown>).occurrences],
    ["plan.targets", (x) => delete (x.plan as Record<string, unknown>).targets],
    ["plan.commits", (x) => delete (x.plan as Record<string, unknown>).commits],
    ["plan.files", (x) => delete (x.plan as Record<string, unknown>).files],
    ["plan.limits", (x) => delete (x.plan as Record<string, unknown>).limits],
    ["plan.lock", (x) => delete (x.plan as Record<string, unknown>).lock],
    ["findings[0].checkedAt", (x) => delete (x.findings as Record<string, unknown>[])[0].checkedAt],
    ["findings[0].finding", (x) => delete (x.findings as Record<string, unknown>[])[0].finding],
    ["findings[0].finding.verdict", (x) => delete ((x.findings as Record<string, unknown>[])[0].finding as Record<string, unknown>).verdict],
  ];

  it.each(drops)("rejects a file without %s", (_name, drop) => {
    const x = raw() as Record<string, unknown>;
    drop(x);
    expect(() => validateSavedScan(x)).toThrow();
  });

  it("rejects a featured key that is not a finding, and non-objects", () => {
    const x = raw() as Record<string, unknown>;
    x.featuredKey = "https://nowhere.example/#";
    expect(() => validateSavedScan(x)).toThrow(/featuredKey/);
    expect(() => validateSavedScan(null)).toThrow();
    expect(() => validateSavedScan("saved")).toThrow();
  });
});

describe("featured comparison", () => {
  it("names a finding whose then side is archived text", () => {
    const s = saved();
    const c = loadFeatured(s);
    expect(c.key).toBe(s.featuredKey);
    expect(c.then.kind).toBe("text");
    expect(c.now.kind === "text" || c.now.kind === "statement").toBe(true);
  });

  it("is labelled as saved, with Checked instead of Today", () => {
    const c = loadFeatured(saved());
    expect(c.header.provenance).toEqual({ source: "saved", savedAt: saved().savedAt });
    const labels = c.timeline.flatMap((g) => g.moments.map((m) => m.label));
    expect(labels.some((l) => l.startsWith("Checked "))).toBe(true);
    expect(labels).not.toContain("Today");
  });

  it("writes the saved line", () => {
    const s = saved();
    const fixed = { ...s, savedAt: "2026-01-10T08:00:00.000Z", plan: { ...s.plan, repo: { ...s.plan.repo, owner: "octocat", repo: "haunted-docs", commitSha: "7d41c9e0aa" } } };
    expect(savedLine(fixed)).toBe("From the demo repository octocat/haunted-docs, saved 10 January 2026 at commit 7d41c9e");
  });

  it("names a repository that nobody can register", () => {
    // lucifer-135 is the project author's own GitHub account, so nobody else can register it.
    expect(saved().plan.repo.owner).toBe("lucifer-135");
    expect(saved().plan.repo.repo).toBe("haunted-docs");
  });

  it("comes from a real scan of examples/haunted-docs", () => {
    const s = saved();
    const files = s.plan.files.map((f) => f.path).sort();
    expect(files).toEqual(["INSTALL.md", "README.md", "docs/reference.html", "package.json"]);
    expect(s.plan.repo.commitSha).toMatch(/^[0-9a-f]{40}$/);
    expect(s.plan.targets.every((t) => t.tag === "")).toBe(true);
    // Every recorded address is one of the planted links, none on a name anyone could register.
    for (const t of s.plan.targets) expect(new URL(t.url).hostname).not.toMatch(/example\.(io|dev)$/);
    expect(s.findings.length).toBe(s.plan.targets.length);
    expect(JSON.stringify(s)).not.toMatch(/scanToken|ghp_|github_pat_/);
  });

  it("matches the demo repository case-insensitively", () => {
    expect(isDemoRepo("OctoCat", "haunted-docs", "octocat/haunted-docs")).toBe(true);
    expect(isDemoRepo("octocat", "haunted-docs", "octocat/other")).toBe(false);
    expect(isDemoRepo("octocat", "x", undefined)).toBe(false);
  });
});

function harness(api: ScanApi) {
  let state: ScanState = initialScanState();
  const dispatch = (e: ScanEvent) => {
    state = scanReducer(state, e);
  };
  const offers: number[] = [];
  const s = saved();
  const demo = createDemoHooks(async () => s, dispatch, () => offers.push(Date.now()));
  const controller = new AbortController();
  const ctx = { owner: "octocat", repo: "haunted-docs", api, dispatch, getState: () => state, signal: controller.signal, demo, wait: async () => undefined };
  return { ctx, offers, controller, state: () => state, saved: s };
}

const never = <T,>(signal?: AbortSignal) =>
  new Promise<T>((_r, reject) => signal?.addEventListener("abort", () => reject(new Error("aborted"))));

function api(over: Partial<ScanApi>): ScanApi {
  return {
    plan: () => never<PlanResponse>(),
    check: () => (async function* (): AsyncGenerator<CheckEvent> {})(),
    recall: (_q, signal) => never<RecallResponse>(signal),
    ...over,
  };
}

function livePlan(s: SavedScan): PlanResponse {
  return { ...s.plan, scanToken: "t", expiresAt: "2026-01-10T09:00:00.000Z" };
}

describe("demo fallbacks", () => {
  it("shows the saved result when the plan has not answered within 10 s", async () => {
    vi.useFakeTimers();
    const h = harness(api({}));
    void runScan(h.ctx);
    await vi.advanceTimersByTimeAsync(9_999);
    expect(h.state().savedBanner).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(h.state().savedBanner?.commitSha).toBe(h.saved.plan.repo.commitSha);
    expect(h.state().entries.size).toBe(h.saved.findings.length);
    h.controller.abort();
  });

  it.each([
    ["a plan error", new ApiError(502, "github-unavailable", "GitHub did not answer")],
    ["a rate limit", new ApiError(429, "rate-limited", "Too many scans", 60)],
  ])("shows the saved result after %s", async (_name, err) => {
    const h = harness(api({ plan: async () => Promise.reject(err) }));
    await runScan(h.ctx);
    await vi.waitFor(() => expect(h.state().savedBanner).toBeDefined());
    expect([...h.state().entries.values()].every((e) => e.provenance.source === "saved")).toBe(true);
  });

  it("offers the saved result when no live finding arrived within 20 s, without stopping the scan", async () => {
    vi.useFakeTimers();
    const h = harness(
      api({
        plan: async () => livePlan(saved()),
        check: (_b, signal) =>
          (async function* (): AsyncGenerator<CheckEvent> {
            await never<void>(signal);
          })(),
      }),
    );
    void runScan(h.ctx);
    await vi.advanceTimersByTimeAsync(19_999);
    expect(h.offers.length).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.offers.length).toBe(1);
    expect(h.state().phase).toBe("checking");
    expect(h.controller.signal.aborted).toBe(false);
    h.controller.abort();
  });

  it("uses the saved recall when a demo recall takes more than 20 s", async () => {
    vi.useFakeTimers();
    const s = saved();
    const featured = s.findings.find((f) => findingKey(f.finding.canonicalUrl, f.finding.fragment) === s.featuredKey);
    if (!featured) throw new Error("no featured finding");
    const h = harness(
      api({
        plan: async () => livePlan(s),
        check: (body) =>
          (async function* (): AsyncGenerator<CheckEvent> {
            for (const t of body.targets) {
              const f = s.findings.find((x) => findingKey(x.finding.canonicalUrl, x.finding.fragment) === t.key);
              if (f) yield { type: "finding", key: t.key, finding: f.finding, checkedAt: "2026-02-01T00:00:00.000Z" };
            }
            yield { type: "done" };
          })(),
        // Every other recall fails at once (and falls back too); the featured one never answers.
        recall: (q, signal) => (q.key === s.featuredKey ? never<RecallResponse>(signal) : Promise.reject(new ApiError(0, "network", "offline"))),
      }),
    );
    const done = runScan(h.ctx);
    await vi.advanceTimersByTimeAsync(19_999);
    expect(h.state().entries.get(s.featuredKey)?.recall.status).toBe("running");
    await vi.advanceTimersByTimeAsync(1);
    const e = h.state().entries.get(s.featuredKey);
    expect(e?.provenance.source).toBe("live");
    expect(e?.recall).toMatchObject({ status: "done", provenance: { source: "saved", savedAt: s.savedAt } });
    h.controller.abort();
    await done;
  });

  it("decodes saved data with dates revived", () => {
    const s = saved();
    const first = s.findings[0];
    const withDate = { ...s, findings: [{ ...first, finding: { ...first.finding, evidence: { ...first.finding.evidence, rdapRegistrationDate: "2023-05-10T00:00:00.000Z" } } }] };
    const d = toSavedData(withDate);
    expect(d.findings[0].finding.evidence.rdapRegistrationDate).toEqual(new Date("2023-05-10T00:00:00.000Z"));
  });
});

describe("scripts/save-demo.ts", () => {
  it("refuses to run without NECRO_LIVE=1 and touches nothing", async () => {
    const git = vi.fn();
    const write = vi.fn();
    const log = vi.fn();
    expect(await saveDemo({}, { git, writeFile: write, log })).toBe(1);
    expect(await saveDemo({ NECRO_LIVE: "0" }, { git, writeFile: write, log })).toBe(1);
    expect(git).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
    expect(log.mock.calls[0][0]).toContain("NECRO_LIVE=1");
  });

  it("refuses a demo repository name that is not owner/repo", async () => {
    const git = vi.fn();
    const log = vi.fn();
    expect(await saveDemo({ NECRO_LIVE: "1", NEXT_PUBLIC_DEMO_REPO: "-bad/x" }, { git, writeFile: vi.fn(), log })).toBe(1);
    expect(git).not.toHaveBeenCalled();
    expect(log.mock.calls[0][0]).toContain("owner/repo");
  });

  it("reads the committed tree of examples/haunted-docs, with sizes and unquoted paths", () => {
    const out = [
      "100644 blob a1b2c3      516\texamples/haunted-docs/INSTALL.md",
      "100644 blob d4e5f6     1769\texamples/haunted-docs/docs/a file.md",
      "120000 blob 0a0b0c        9\texamples/haunted-docs/link.md",
      "100644 blob 0d0e0f       12\texamples/other/README.md",
      "",
    ].join("\0");
    expect(parseLsTree(out, DEMO_SOURCE)).toEqual([
      { path: "INSTALL.md", type: "blob", mode: "100644", size: 516 },
      { path: "docs/a file.md", type: "blob", mode: "100644", size: 1769 },
      { path: "link.md", type: "blob", mode: "120000", size: 9 },
    ]);
  });

  it("reads blame dates and commit ids per line", () => {
    const a = "a".repeat(40);
    const b = "b".repeat(40);
    const out = [
      `${a} 1 1 2`,
      "author Octocat",
      "author-time 1552406400",
      "\t# Title",
      `${a} 2 2`,
      "\tline two",
      `${b} 5 3 1`,
      "author-time 1700000000",
      "\tline three",
      `${"0".repeat(40)} 4 4 1`,
      "author-time 1800000000",
      "\tuncommitted",
      "",
    ].join("\n");
    const lines = parseBlame(out);
    expect(lines.get(1)).toEqual({ oid: a, date: new Date(1552406400 * 1000) });
    expect(lines.get(2)).toEqual({ oid: a, date: new Date(1552406400 * 1000) });
    expect(lines.get(3)).toEqual({ oid: b, date: new Date(1700000000 * 1000) });
    expect(lines.has(4)).toBe(false);
  });

  describe("--source <folder>", () => {
    const sha = "c".repeat(40);
    /** A fake git that answers the three setup commands and records every call. */
    function fakeGit(prefix = "", tree = "") {
      const calls: string[][] = [];
      const git: RunGit = async (args) => {
        calls.push(args);
        const out = args[0] === "rev-parse" && args.includes("--show-prefix") ? prefix : args[0] === "rev-parse" && args.includes("--abbrev-ref") ? "main" : args[0] === "rev-parse" ? sha : args[0] === "ls-tree" ? tree : "";
        return { stdout: Buffer.from(out) };
      };
      return { git, calls };
    }
    const live = { NECRO_LIVE: "1" };

    it("runs every git command in the checkout and uses paths without the examples/haunted-docs prefix", async () => {
      const { git, calls } = fakeGit();
      const cwds: string[] = [];
      const log = vi.fn();
      const code = await saveDemo(live, { git: undefined, gitIn: (cwd) => (cwds.push(cwd), git), writeFile: vi.fn(), log }, ["--source", "../haunted-docs"]);
      expect(code).toBe(1); // the fake tree is empty, so the run stops before any network request
      expect(cwds).toEqual([resolve("../haunted-docs")]);
      expect(calls.length).toBeGreaterThan(0);
      expect(calls.flat().some((a) => a.includes("examples/haunted-docs"))).toBe(false);
      expect(calls.some((a) => a[0] === "rev-parse" && a.includes("HEAD"))).toBe(true);
      expect(calls.find((a) => a[0] === "ls-tree")).toEqual(["ls-tree", "-r", "-l", "-z", sha]);
      expect(log.mock.calls.flat().join("\n")).not.toContain("examples/haunted-docs");
    });

    it("refuses a folder that is not the root of a git checkout", async () => {
      const { git, calls } = fakeGit("examples/haunted-docs/");
      const log = vi.fn();
      expect(await saveDemo(live, { gitIn: () => git, writeFile: vi.fn(), log }, ["--source", "examples/haunted-docs"])).toBe(1);
      expect(log.mock.calls.flat().join("\n")).toContain("root of a git checkout");
      expect(calls.some((a) => a[0] === "ls-tree")).toBe(false);
    });

    it("refuses a folder that is not a git checkout at all", async () => {
      const log = vi.fn();
      const git: RunGit = async () => {
        throw new Error("fatal: not a git repository");
      };
      expect(await saveDemo(live, { gitIn: () => git, writeFile: vi.fn(), log }, ["--source", "nowhere"])).toBe(1);
      expect(log.mock.calls.flat().join("\n")).toContain("root of a git checkout");
    });

    it("refuses --source without a folder and unknown options", async () => {
      const gitIn = vi.fn();
      const log = vi.fn();
      expect(await saveDemo(live, { gitIn, writeFile: vi.fn(), log }, ["--source"])).toBe(1);
      expect(await saveDemo(live, { gitIn, writeFile: vi.fn(), log }, ["--sorce", "x"])).toBe(1);
      expect(gitIn).not.toHaveBeenCalled();
    });

    it("builds paths with the folder prefix only when there is no source", () => {
      const here = demoPaths(undefined);
      expect(here.folder).toBe(DEMO_SOURCE);
      expect(here.file("docs/a.md")).toBe(`${DEMO_SOURCE}/docs/a.md`);
      expect(here.lsTree).toEqual(["--full-tree", "SHA", "--", DEMO_SOURCE]);
      const own = demoPaths("../haunted-docs");
      expect(own.folder).toBe("");
      expect(own.file("docs/a.md")).toBe("docs/a.md");
      expect(own.lsTree).toEqual(["SHA"]);
    });

    it("reads a tree whose root is the demo folder", () => {
      const out = ["100644 blob a1b2c3      516\tINSTALL.md", "100644 blob d4e5f6     1769\tdocs/a file.md", ""].join("\0");
      expect(parseLsTree(out, "")).toEqual([
        { path: "INSTALL.md", type: "blob", mode: "100644", size: 516 },
        { path: "docs/a file.md", type: "blob", mode: "100644", size: 1769 },
      ]);
    });
  });
  it("features a dead finding with archived text, preferring one that also has live text", () => {
    const s = toSavedData(saved());
    const base = s.findings[0].finding;
    const entry = (key: string, verdict: Entry["finding"]["verdict"], reasonCode: Entry["finding"]["reasonCode"], then?: string, live?: string): Entry => ({
      key,
      finding: { ...base, canonicalUrl: key.slice(0, -1), verdict, reasonCode },
      checkedAt: "2026-01-10T08:00:00.000Z",
      provenance: { source: "live" },
      fixes: "done",
      recall:
        then === undefined
          ? { status: "none" }
          : {
              status: "done",
              provenance: { source: "live" },
              response: live === undefined
                ? { key, want: "then", then: { ran: true, snapshotTimestamp: "20190304101010", snapshotUrl: "https://web.archive.org/x", archiveText: then }, archive: { status: "ok" } }
                : { key, want: "both", seance: { ran: true, evidence: { snapshotTimestamp: "20190304101010", snapshotUrl: "https://web.archive.org/x", drift: 0.5, archiveText: then, liveText: live, wordDiff: "" } }, archive: { status: "ok" } },
            },
    });
    const ghost = entry("https://a.example.com/#", "ghost", "http-404", "old text");
    const zombie = entry("https://b.example.com/#", "zombie", "fragment-missing", "old text", "new text");
    const noText = entry("https://c.example.com/#", "vampire", "parked");
    const alive = entry("https://d.example.com/#", "alive", "ok", "old", "new");
    expect(pickFeatured([ghost, zombie, noText, alive], [ghost.key, zombie.key])).toBe(zombie.key);
    expect(pickFeatured([ghost, noText, alive])).toBe(ghost.key);
    expect(pickFeatured([noText, alive])).toBeUndefined();
    const drift = entry("https://e.example.com/#", "zombie", "content-drift", "old");
    expect(pickFeatured([zombie, drift])).toBe(drift.key);
  });
});
