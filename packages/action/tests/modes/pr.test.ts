import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { CdxQueryOptions } from "@link-necromancer/core/pure";
import { RepoError, createGit } from "@link-necromancer/core/node";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { emitAnnotations, runPrMode, type ModeDeps } from "../../src/modes/pr.js";
import { SUMMARY_MARKER } from "../../src/render/pr-comment.js";
import type { ActionContext } from "../../src/runner/context.js";
import { testContext } from "../support/context.js";
import { fakeApi, type FakeApiOptions } from "../support/fake-api.js";
import { finding, occ } from "../support/findings.js";
import { fakeNet } from "../support/net.js";
import { tempRepo, type TempRepo } from "../support/repo.js";
import { fakeRunner } from "../support/runner.js";

const NOW = () => new Date("2026-06-01T00:00:00.000Z");
const repos: TempRepo[] = [];

afterEach(() => {
  for (const r of repos.splice(0)) r.remove();
});

interface PrRepo {
  repo: TempRepo;
  base: string;
  head: string;
}

/** A base commit, a feature commit on top, and (by default) the merge commit GitHub checks out. */
function prRepo(baseFiles: Record<string, string>, headFiles: Record<string, string>, merge = true): PrRepo {
  const repo = tempRepo();
  repos.push(repo);
  const base = repo.commit(baseFiles, "base");
  repo.git("checkout", "-q", "-b", "feature");
  repo.commit(headFiles, "feature");
  if (merge) {
    repo.git("checkout", "-q", "main");
    repo.git("merge", "-q", "--no-ff", "-m", "merge", "feature");
  }
  return { repo, base, head: repo.git("rev-parse", "HEAD") };
}

function prContext(p: PrRepo, extra: Partial<ActionContext> = {}): ActionContext {
  return testContext({
    mode: "pr",
    eventName: "pull_request",
    workspace: p.repo.dir,
    sha: p.head,
    ref: "refs/pull/1/merge",
    pullRequest: { number: 1, baseSha: p.base, isFork: false },
    ...extra,
  });
}

async function run(p: PrRepo, extra: Partial<ActionContext> = {}, apiOpts: FakeApiOptions = {}, net = fakeNet(), more: Partial<ModeDeps> = {}) {
  const runner = fakeRunner();
  const api = fakeApi(apiOpts);
  const result = await runPrMode(prContext(p, extra), { runner, api, git: createGit(p.repo.dir), now: NOW, ports: net.ports, ...more });
  return { result, runner, api, net };
}

const CAPTURE = { timestamp: "20240101000000", status: 200, url: "https://acme.dev/n" };

/** Fix-search CDX queries filter on status 200; the scan's own history lookup does not. */
function isFixSearch(options: CdxQueryOptions): boolean {
  return options.statusFilter !== undefined;
}

const OLD = "[old](https://acme.dev/old)\n";

describe("runPrMode", () => {
  it("uses HEAD^1 of a merge checkout as the base and scans only the changed lines", async () => {
    const p = prRepo({ "docs/a.md": OLD }, { "docs/a.md": `${OLD}[new](https://acme.dev/new)\n`, "docs/b.md": "plain\n" });
    const { result, net, api } = await run(p);
    expect(net.requests).toContain("https://acme.dev/new");
    expect(net.requests).not.toContain("https://acme.dev/old");
    expect(result.findings).toBe(1);
    expect(result.exitCode).toBe(0); // ghost does not meet the default failOn (vampire)
    expect(api.comments).toHaveLength(1);
    expect(api.comments[0]!.body.startsWith(SUMMARY_MARKER)).toBe(true);
    expect(api.comments[0]!.body).toContain("acme.dev/new");
  });

  it("uses merge-base with pull_request.base.sha for a head checkout", async () => {
    const p = prRepo({ "docs/a.md": OLD }, { "docs/a.md": `${OLD}[new](https://acme.dev/new)\n` }, false);
    const { net } = await run(p);
    expect(net.requests).toContain("https://acme.dev/new");
    expect(net.requests).not.toContain("https://acme.dev/old");
  });

  it("throws MISSING_COMMIT with a fetch-depth hint when the base commit is not in the clone", async () => {
    const p = prRepo({ "a.md": OLD }, { "a.md": `${OLD}x\n` }, false);
    const err = await run(p, { pullRequest: { number: 1, baseSha: "c".repeat(40), isFork: false } }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RepoError);
    expect((err as RepoError).code).toBe("MISSING_COMMIT");
    expect((err as RepoError).message).toMatch(/fetch-depth/);
  });

  it("searches for fixes before the comment and the annotations are written", async () => {
    const p = prRepo({ "a.md": "text\n" }, { "a.md": "text\n[n](https://acme.dev/n)\n" });
    const net = fakeNet({}, { cdx: (_url, options) => (isFixSearch(options) ? [CAPTURE] : []) });
    const { api, runner, result } = await run(p, {}, {}, net);
    expect(net.cdxQueries.some((q) => isFixSearch(q.options))).toBe(true);
    const body = api.comments[0]!.body;
    expect(body).toContain("snapshot-pin");
    expect(body).toContain("web.archive.org/web/20240101000000");
    expect(body).not.toContain("none found");
    expect(body).not.toContain("not searched");
    const warning = runner.log.find((l) => l.kind === "warning" && l.loc?.file === "a.md");
    expect(warning?.msg).toContain("Suggested fix: https://web.archive.org/web/20240101000000");
    expect(result.exitCode).toBe(0);
  });

  it("says none found when the search finished without a fix", async () => {
    const p = prRepo({ "a.md": "text\n" }, { "a.md": "text\n[n](https://acme.dev/n)\n" });
    const { api } = await run(p);
    expect(api.comments[0]!.body).toContain("none found");
  });

  it("does not fail the run when the fix search is cut off, and says not searched", async () => {
    const p = prRepo({ "a.md": "text\n" }, { "a.md": "text\n[n](https://acme.dev/n)\n" });
    const net = fakeNet({}, { cdx: () => [] });
    const hang = net.ports.wayback.cdxQuery;
    net.ports.wayback.cdxQuery = (url, options) => (isFixSearch(options) ? new Promise(() => {}) : hang(url, options));
    const { api, result, runner } = await run(p, { failOn: "ghost" }, {}, net, { fixSearchTimeLimitMs: 200 });
    const body = api.comments[0]!.body;
    expect(body).toContain("not searched");
    expect(body).not.toContain("none found");
    expect(result).toMatchObject({ exitCode: 1, findings: 1 });
    expect(runner.of("info").join("\n")).toMatch(/not searched/);
  });

  it("writes SARIF even when there are no findings, and makes no comment", async () => {
    const p = prRepo({ "a.md": "text\n" }, { "a.md": "text\nmore text\n" });
    const { result, api } = await run(p);
    const sarif = JSON.parse(readFileSync(join(p.repo.dir, "necromancer.sarif"), "utf8")) as { version: string; runs: Array<{ results: unknown[] }> };
    expect(sarif.version).toBe("2.1.0");
    expect(sarif.runs[0]!.results).toEqual([]);
    expect(result).toMatchObject({ exitCode: 0, findings: 0, failed: false });
    expect(api.writes()).toEqual([]);
  });

  it("writes SARIF to the sarif-file input path", async () => {
    const p = prRepo({ "a.md": "text\n" }, { "a.md": "text\n[n](https://acme.dev/n)\n" });
    await run(p, { sarifFile: "out/report.sarif" });
    expect(existsSync(join(p.repo.dir, "out/report.sarif"))).toBe(true);
  });

  it("for a fork PR makes no API write and puts the summary in the step summary", async () => {
    const p = prRepo({ "a.md": "text\n" }, { "a.md": "text\n[n](https://acme.dev/n)\n" });
    const { api, runner } = await run(p, { pullRequest: { number: 1, baseSha: p.base, isFork: true } });
    expect(api.calls).toEqual([]);
    expect(runner.summary.join("\n")).toContain(SUMMARY_MARKER);
    expect(runner.of("warning").join("\n")).toMatch(/fork/);
  });

  it("continues with a warning and the step summary when the comment call returns 403", async () => {
    const p = prRepo({ "a.md": "text\n" }, { "a.md": "text\n[n](https://acme.dev/n)\n" });
    const { result, runner } = await run(p, { failOn: "ghost" }, { deny: ["createIssueComment"] });
    expect(runner.of("warning").join("\n")).toContain("pull-requests: write");
    expect(runner.summary.join("\n")).toContain(SUMMARY_MARKER);
    expect(result.exitCode).toBe(1);
  });

  it("lets the fail-on input win over the base config", async () => {
    const p = prRepo(
      { "necromancer.config.json": '{"failOn":"none"}', "a.md": "text\n" },
      { "a.md": "text\n[n](https://acme.dev/n)\n" },
    );
    expect((await run(p)).result.exitCode).toBe(0);
    expect((await run(p, { failOn: "ghost" })).result).toMatchObject({ exitCode: 1, failed: true });
  });

  it("applies the baseline from the base commit", async () => {
    const p = prRepo({ "a.md": "text\n" }, { "a.md": "text\n[n](https://acme.dev/n)\n" });
    const first = await run(p, { failOn: "ghost" });
    expect(first.result.exitCode).toBe(1);
    // Fingerprint of a.md + the URL + http-404, committed in a new base.
    const { fingerprint, serializeBaseline } = await import("@link-necromancer/core/node");
    const fp = fingerprint("a.md", "https://acme.dev/n", "http-404");
    const q = prRepo({ "a.md": "text\n", ".necromancer/baseline.json": serializeBaseline([fp]) }, { "a.md": "text\n[n](https://acme.dev/n)\n" });
    const second = await run(q, { failOn: "ghost" });
    expect(second.result).toMatchObject({ exitCode: 0, findings: 0 });
  });

  it("property 12: weakening failOn, failOnMinConfidence or the baseline in the head never changes the exit code", async () => {
    const weaker = fc.record({
      failOn: fc.constantFrom("none", "vampire", "wanderer"),
      failOnMinConfidence: fc.double({ min: 0.96, max: 1, noNaN: true }),
      baseline: fc.boolean(),
    });
    const { fingerprint, serializeBaseline } = await import("@link-necromancer/core/node");
    const fp = fingerprint("a.md", "https://acme.dev/n", "http-404");
    await fc.assert(
      fc.asyncProperty(weaker, async (w) => {
        const head: Record<string, string> = {
          "a.md": "text\n[n](https://acme.dev/n)\n",
          "necromancer.config.json": JSON.stringify({ failOn: w.failOn, failOnMinConfidence: w.failOnMinConfidence }),
        };
        if (w.baseline) head[".necromancer/baseline.json"] = serializeBaseline([fp]);
        const p = prRepo({ "necromancer.config.json": '{"failOn":"ghost"}', "a.md": "text\n" }, head);
        const { result } = await run(p);
        expect(result.exitCode).toBe(1);
      }),
      { numRuns: 4, seed: 12 },
    );
  }, 120_000);
});

describe("emitAnnotations", () => {
  it("emits error for vampire and warning for ghost and zombie, at most 10 per level, with file and line", () => {
    const runner = fakeRunner();
    const many = (verdict: "vampire" | "ghost" | "zombie", reason: "parked" | "http-404" | "soft-404", n: number) =>
      Array.from({ length: n }, (_, i) =>
        finding(verdict, reason, `https://${verdict}${i}.dev/`, { occurrences: [occ(`docs/${verdict}.md`, i + 1, `https://${verdict}${i}.dev/`)] }),
      );
    const omitted = emitAnnotations(
      [...many("vampire", "parked", 12), ...many("ghost", "http-404", 7), ...many("zombie", "soft-404", 6), finding("wanderer", "https-upgrade", "http://w.dev/")],
      runner,
    );
    const errors = runner.log.filter((l) => l.kind === "error");
    const warnings = runner.log.filter((l) => l.kind === "warning");
    expect(errors).toHaveLength(10);
    expect(warnings).toHaveLength(10);
    expect(omitted).toEqual({ error: 2, warning: 3 });
    expect(errors[0]!.loc).toMatchObject({ file: "docs/vampire.md", line: 1 });
    expect(errors[0]!.msg).toContain("vampire/parked");
    expect(runner.log.some((l) => l.msg.includes("w.dev"))).toBe(false);
  });
});
