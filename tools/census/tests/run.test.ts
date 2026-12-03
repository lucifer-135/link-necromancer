import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Scheduler } from "@link-necromancer/core";
import { makeMockGitHubClient } from "@link-necromancer/core/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CensusInput } from "../src/input.js";
import { inputDigest } from "../src/input.js";
import { formatProgress, runCensus, type CensusProgress, type CensusRunOptions } from "../src/run.js";
import { sampleUrls } from "../src/sample.js";
import { loadDone, loadResults } from "../src/state.js";
import { fakeWeb, makeBareRepo, recordingExecFile } from "./helpers.js";

const ENGINE = "0.0.1";
const METHOD = "A fixed test sample.";

let work: string;
let stateDir: string;

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), "census-run-test-"));
  stateDir = join(work, "state");
});

afterEach(() => {
  rmSync(work, { recursive: true, force: true });
});

function input(repos: string[], method = METHOD): CensusInput {
  return { selectedAt: "2026-12-03", method, repos };
}

function options(over: Partial<CensusRunOptions> & Pick<CensusRunOptions, "input" | "ports" | "base">): CensusRunOptions {
  return {
    engine: ENGINE,
    stateDir,
    scheduler: new Scheduler(),
    concurrency: 1,
    ...over,
  };
}

const page = (slug: string, i: number): string => `https://censushost-${slug.split("/")[0]}.com/p${i}`;

describe("runCensus on local bare repositories", () => {
  it("checks each repository's links, records failures and removes every clone", async () => {
    let base = makeBareRepo(work, "ownera/repoa", {
      "README.md": `[a](${page("ownera/x", 1)}) [b](${page("ownera/x", 2)})\n`,
      "docs/guide.html": `<a href="${page("ownera/x", 1)}">again</a>`,
    });
    base = makeBareRepo(work, "ownerb/repob", { "README.md": `see ${page("ownerb/x", 1)}\n` });
    const web = fakeWeb({ [page("ownera/x", 1)]: 200, [page("ownerb/x", 1)]: 200 });
    const progress: CensusProgress[] = [];
    const summary = await runCensus(
      options({
        input: input(["ownera/repoa", "ownerz/missing", "ownerb/repob"]),
        ports: web.ports,
        base,
        onProgress: (p) => progress.push(p),
      }),
    );
    expect(summary).toEqual({ done: 3, total: 3, failed: 1, linksChecked: 3, stopped: false });
    expect(progress.map((p) => p.done)).toEqual([1, 2, 3]);

    const digest = inputDigest(input(["ownera/repoa", "ownerz/missing", "ownerb/repob"]));
    const [a, missing, b] = loadResults(stateDir, digest, ENGINE, ["ownera/repoa", "ownerz/missing", "ownerb/repob"]);
    expect(a).toMatchObject({ slug: "ownera/repoa", status: "ok", uniqueUrls: 2, checked: 2 });
    const byUrl = new Map(a!.findings.map((f) => [f.canonicalUrl, f]));
    expect(byUrl.get(page("ownera/x", 1))).toMatchObject({ verdict: "alive", reasonCode: "ok" });
    expect(byUrl.get(page("ownera/x", 2))).toMatchObject({
      verdict: "ghost",
      reasonCode: "http-404",
      archiveHistory: "never-captured",
    });
    expect(missing).toEqual({ slug: "ownerz/missing", status: "failed", failure: "clone", uniqueUrls: 0, checked: 0, findings: [] });
    expect(b).toMatchObject({ status: "ok", checked: 1 });

    const clones = join(stateDir, "clones");
    expect(existsSync(clones) ? readdirSync(clones) : []).toEqual([]);
  }, 120_000);

  it("checks at most 100 URLs, chosen by the hash rule, and labels links that run code", async () => {
    const urls = Array.from({ length: 120 }, (_, i) => `https://censushost-many.com/doc/${i}`);
    const readme = [
      ...urls.map((u) => `- <${u}>`),
      "",
      "```sh",
      "curl -fsSL https://censushost-install.com/install.sh | sh",
      "```",
      "",
    ].join("\n");
    const base = makeBareRepo(work, "ownerm/many", { "README.md": readme });
    const web = fakeWeb({});
    await runCensus(options({ input: input(["ownerm/many"]), ports: web.ports, base }));
    const [r] = loadResults(stateDir, inputDigest(input(["ownerm/many"])), ENGINE, ["ownerm/many"]);
    const all = [...urls, "https://censushost-install.com/install.sh"];
    expect(r!.uniqueUrls).toBe(121);
    expect(r!.checked).toBe(100);
    expect(r!.findings.map((f) => f.canonicalUrl).sort()).toEqual(sampleUrls("ownerm/many", all).sort());
    const install = r!.findings.find((f) => f.canonicalUrl.includes("censushost-install"));
    if (install) expect(install.runsCode).toEqual(["pipe-to-shell"]);
    // Only sampled pages (and their probes) were requested.
    const sampled = new Set(r!.findings.map((f) => new URL(f.canonicalUrl).pathname));
    for (const u of urls) {
      if (!sampled.has(new URL(u).pathname)) expect(web.requests).not.toContain(u);
    }
  }, 120_000);

  it("labels a link piped to a shell", async () => {
    const base = makeBareRepo(work, "ownerc/code", {
      "README.md": "```sh\ncurl -fsSL https://censushost-install.com/install.sh | sh\n```\n",
    });
    const web = fakeWeb({ "https://censushost-install.com/install.sh": 200 });
    await runCensus(options({ input: input(["ownerc/code"]), ports: web.ports, base }));
    const [r] = loadResults(stateDir, inputDigest(input(["ownerc/code"])), ENGINE, ["ownerc/code"]);
    expect(r!.findings).toEqual([
      expect.objectContaining({ canonicalUrl: "https://censushost-install.com/install.sh", runsCode: ["pipe-to-shell"] }),
    ]);
  }, 120_000);

  it("skips files over 1 MiB, reads at most maxFiles files, and leaves out reserved names", async () => {
    const big = `${page("ownerf/x", 9)}\n${"x".repeat(1024 * 1024)}`;
    const base = makeBareRepo(work, "ownerf/files", {
      "a.md": `${page("ownerf/x", 1)}\n`,
      "b.md": `${page("ownerf/x", 2)} https://example.com/reserved http://127.0.0.1/admin http://[::1]/admin https://api.service.test/x http://localhost:3000/\n`,
      "c.md": `${page("ownerf/x", 3)}\n`,
      "big.md": big,
      "script.js": `fetch("${page("ownerf/x", 4)}")\n`,
    });
    const web = fakeWeb({});
    await runCensus(options({ input: input(["ownerf/files"]), ports: web.ports, base, maxFiles: 2 }));
    const [r] = loadResults(stateDir, inputDigest(input(["ownerf/files"])), ENGINE, ["ownerf/files"]);
    // a.md and b.md are the first two selected files; big.md is too large and script.js is not selected.
    expect(r!.findings.map((f) => f.canonicalUrl).sort()).toEqual([page("ownerf/x", 1), page("ownerf/x", 2)]);
    expect(
      web.requests.some((u) => ["example.com", "127.0.0.1", "[::1]", "service.test", "localhost"].some((h) => u.includes(h))),
    ).toBe(false);
  }, 120_000);

  it("ignores the repository's necromancer.config.json", async () => {
    const base = makeBareRepo(work, "ownerg/config", {
      "necromancer.config.json": JSON.stringify({ ignoreUrls: ["*"], include: ["nothing/**"], seance: { enabled: false } }),
      "README.md": `${page("ownerg/x", 1)}\n`,
    });
    const web = fakeWeb({});
    await runCensus(options({ input: input(["ownerg/config"]), ports: web.ports, base }));
    const [r] = loadResults(stateDir, inputDigest(input(["ownerg/config"])), ENGINE, ["ownerg/config"]);
    expect(r!.findings).toEqual([
      expect.objectContaining({ canonicalUrl: page("ownerg/x", 1), verdict: "ghost", archiveHistory: "never-captured" }),
    ]);
  }, 120_000);

  it("resumes an interrupted run without rescanning, and rescans when the input changes", async () => {
    const slugs = ["owner1/r", "owner2/r", "owner3/r", "owner4/r"];
    let base = "";
    for (const s of slugs) base = makeBareRepo(work, s, { "README.md": `${page(s, 1)}\n` });
    const web = fakeWeb({});

    const controller = new AbortController();
    const first = recordingExecFile();
    const stopped = await runCensus(
      options({
        input: input(slugs),
        ports: web.ports,
        base,
        execFile: first.fn,
        signal: controller.signal,
        onProgress: (p) => {
          if (p.done === 2) controller.abort();
        },
      }),
    );
    expect(stopped.stopped).toBe(true);
    expect(stopped.done).toBe(2);
    expect(first.log.urls.map((u) => u.slice(base.length))).toEqual(["owner1/r.git", "owner2/r.git"]);
    expect(loadDone(stateDir, inputDigest(input(slugs)), ENGINE)).toEqual(new Set(["owner1/r", "owner2/r"]));

    const second = recordingExecFile();
    const progress: CensusProgress[] = [];
    const resumed = await runCensus(
      options({ input: input(slugs), ports: web.ports, base, execFile: second.fn, onProgress: (p) => progress.push(p) }),
    );
    expect(second.log.urls.map((u) => u.slice(base.length))).toEqual(["owner3/r.git", "owner4/r.git"]);
    expect(resumed).toEqual({ done: 4, total: 4, failed: 0, linksChecked: 4, stopped: false });
    expect(progress.map((p) => p.done)).toEqual([3, 4]);

    const changed = recordingExecFile();
    await runCensus(
      options({ input: input(slugs, "Another test sample."), ports: web.ports, base, execFile: changed.fn }),
    );
    expect(changed.log.urls).toHaveLength(4);

    const engine = recordingExecFile();
    await runCensus(options({ input: input(slugs), ports: web.ports, base, execFile: engine.fn, engine: "0.0.2" }));
    expect(engine.log.urls).toHaveLength(4);
  }, 180_000);

  it("stores nothing for a repository stopped half way and removes its clone", async () => {
    const base = makeBareRepo(work, "ownerh/half", { "README.md": `${page("ownerh/x", 1)}\n` });
    const controller = new AbortController();
    const web = fakeWeb({});
    const http = web.ports.http;
    web.ports.http = {
      fetch: (url, opts) => {
        controller.abort();
        return http.fetch(url, opts);
      },
    };
    const summary = await runCensus(
      options({ input: input(["ownerh/half"]), ports: web.ports, base, signal: controller.signal }),
    );
    expect(summary).toMatchObject({ done: 0, stopped: true });
    expect(loadDone(stateDir, inputDigest(input(["ownerh/half"])), ENGINE)).toEqual(new Set());
    const clones = join(stateDir, "clones");
    expect(existsSync(clones) ? readdirSync(clones) : []).toEqual([]);
  }, 120_000);

  it("works on several repositories at once through one scheduler, so per-host limits hold", async () => {
    const slugs = ["ownerp/one", "ownerq/two", "ownerr/three"];
    let base = "";
    const shared = (i: number): string => `https://censushost-shared.com/s${i}`;
    for (const s of slugs) {
      base = makeBareRepo(work, s, {
        "README.md": [1, 2, 3, 4].map((i) => `- <${shared(i)}?from=${s.split("/")[0]}>`).join("\n"),
      });
    }
    const web = fakeWeb({}, 25);
    const clones = recordingExecFile();
    const summary = await runCensus(
      options({
        input: input(slugs),
        ports: web.ports,
        base,
        execFile: clones.fn,
        concurrency: 3,
        scheduler: new Scheduler({ perHostConcurrency: 1 }),
      }),
    );
    expect(summary.done).toBe(3);
    expect(clones.log.maxConcurrent).toBeGreaterThan(1);
    expect(web.requests.length).toBeGreaterThan(3);
    expect(web.maxPerHost()).toBe(1);
  }, 120_000);

  it("marks a GitHub 404 whose owner lookup failed, and only that one", async () => {
    const links = {
      limited: "https://github.com/OwnerLimited/tool",
      limitedAlive: "https://github.com/ownerlimited/other",
      known: "https://github.com/ownerknown/tool",
      gone: "https://github.com/ownergone/tool",
      plain: page("ownerk/x", 1),
    };
    const base = makeBareRepo(work, "ownerk/gh", { "README.md": Object.values(links).map((u) => `- <${u}>`).join("\n") });
    const web = fakeWeb({ [links.limitedAlive]: 200 });
    const calls: string[] = [];
    web.ports.github = makeMockGitHubClient({
      ownerStatuses: { ownerlimited: "unknown", ownerknown: "exists", ownergone: "missing" },
      ownerCalls: calls,
    });
    await runCensus(options({ input: input(["ownerk/gh"]), ports: web.ports, base }));
    const [r] = loadResults(stateDir, inputDigest(input(["ownerk/gh"])), ENGINE, ["ownerk/gh"]);
    const byUrl = new Map(r!.findings.map((f) => [f.canonicalUrl, f]));
    expect(byUrl.get(links.limited)).toMatchObject({ verdict: "ghost", reasonCode: "http-404", ownerLookupFailed: true });
    expect(byUrl.get(links.limitedAlive)?.ownerLookupFailed).toBeUndefined();
    expect(byUrl.get(links.known)).toMatchObject({ verdict: "ghost", reasonCode: "http-404" });
    expect(byUrl.get(links.known)?.ownerLookupFailed).toBeUndefined();
    expect(byUrl.get(links.gone)).toMatchObject({ verdict: "vampire", reasonCode: "namespace-available" });
    expect(byUrl.get(links.gone)?.ownerLookupFailed).toBeUndefined();
    expect(byUrl.get(links.plain)?.ownerLookupFailed).toBeUndefined();
    expect(calls.sort()).toEqual(["ownergone", "ownerknown", "ownerlimited"]);
  }, 120_000);

  it("counts a GitHub client that throws as a failed owner lookup", async () => {
    const link = "https://github.com/ownerthrows/tool";
    const base = makeBareRepo(work, "ownert/gh", { "README.md": `<${link}>\n` });
    const web = fakeWeb({});
    web.ports.github = {
      ...makeMockGitHubClient({}),
      ownerStatus: () => Promise.reject(new Error("socket hang up")),
    };
    await runCensus(options({ input: input(["ownert/gh"]), ports: web.ports, base }));
    const [r] = loadResults(stateDir, inputDigest(input(["ownert/gh"])), ENGINE, ["ownert/gh"]);
    expect(r!.findings).toEqual([expect.objectContaining({ canonicalUrl: link, verdict: "ghost", ownerLookupFailed: true })]);
  }, 120_000);
});

describe("formatProgress", () => {
  it("prints counts only", () => {
    expect(formatProgress({ done: 12, total: 100, failed: 0, linksChecked: 340 })).toBe("12/100 done, 340 links checked");
    expect(formatProgress({ done: 3, total: 4, failed: 1, linksChecked: 1 })).toBe("3/4 done, 1 link checked, 1 failed");
  });
});
