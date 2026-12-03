import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Git, NodePortsOptions } from "@link-necromancer/core/node";
import { engineId, engineVersion, main, type CensusPaths, type MainDeps } from "../src/main.js";
import { serializeInput } from "../src/select.js";
import { fakeWeb, makeBareRepo } from "./helpers.js";

let work: string;
let paths: CensusPaths;

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), "census-main-test-"));
  paths = { input: join(work, "repos.json"), stateDir: join(work, ".census"), outDir: join(work, "out") };
});

afterEach(() => {
  rmSync(work, { recursive: true, force: true });
});

function capture(): { deps: Pick<MainDeps, "stdout" | "stderr">; out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return { deps: { stdout: (l) => out.push(l), stderr: (l) => err.push(l) }, out, err };
}

function writeInput(repos: string[], method = "A fixed test sample, chosen by hand for this test."): void {
  writeFileSync(paths.input, serializeInput({ selectedAt: "2026-12-03", method, repos }));
}

describe("main", () => {
  it("reads the engine version from core", () => {
    expect(engineVersion()).toMatch(/^\d+\.\d+\.\d+/);
  });

  it("names the engine by the core version and the last commit of packages/core", async () => {
    const sha = "0123456789abcdef0123456789abcdef01234567";
    const calls: string[][] = [];
    const fakeGit = (answers: Record<string, { code: number; out: string }>): Git => ({
      cwd: "/core",
      run: async (args) => {
        calls.push([...args]);
        const a = answers[args[0]!] ?? { code: 0, out: "" };
        return { code: a.code, stdout: Buffer.from(a.out), stderr: "" };
      },
    });
    const version = engineVersion();
    expect(await engineId({ git: fakeGit({ log: { code: 0, out: `${sha}\n` } }) })).toBe(`${version}+${sha}`);
    expect(calls[0]).toEqual(["log", "-1", "--format=%H", "--", "."]);
    expect(calls[1]).toEqual(["status", "--porcelain", "-z", "--untracked-files=all", "--", "."]);
    expect(
      await engineId({ git: fakeGit({ log: { code: 0, out: `${sha}\n` }, status: { code: 0, out: " M src/a.ts\0" } }) }),
    ).toBe(`${version}+${sha}.dirty`);
    expect(
      await engineId({ git: fakeGit({ log: { code: 0, out: `${sha}\n` }, status: { code: 128, out: "" } }) }),
    ).toBe(`${version}+${sha}.dirty`);
    // Git cannot name a commit: the version alone.
    expect(await engineId({ git: null })).toBe(version);
    expect(await engineId({ git: fakeGit({ log: { code: 128, out: "" } }) })).toBe(version);
    expect(await engineId({ git: fakeGit({ log: { code: 0, out: "not a sha\n" } }) })).toBe(version);
    expect(
      await engineId({ git: { cwd: "/core", run: () => Promise.reject(new Error("git was not found on PATH")) } }),
    ).toBe(version);
    // The real checkout.
    expect(await engineId()).toMatch(/^\d+\.\d+\.\d+(\+[0-9a-f]{40}(\.dirty)?)?$/);
  });

  it("passes GITHUB_TOKEN to the ports and never prints or stores it", async () => {
    const secret = "ghp_zqcensustesttoken0123456789";
    const base = makeBareRepo(work, "ownertok/repo", { "README.md": "- <https://github.com/ownertok/gone>\n" });
    writeInput(["ownertok/repo"]);
    const web = fakeWeb({});
    const seen: NodePortsOptions[] = [];
    const io = capture();
    const code = await main(["run"], {
      ...io.deps,
      paths,
      base,
      installSignalHandlers: false,
      env: { GITHUB_TOKEN: secret },
      createPorts: (o) => {
        seen.push(o);
        return web.ports;
      },
    });
    expect(code).toBe(0);
    expect(seen.map((o) => o.githubToken)).toEqual([secret]);
    expect(seen[0]!.git).toBeNull();
    expect([...io.out, ...io.err].join("\n")).not.toContain(secret);
    for (const name of readdirSync(join(paths.stateDir, "results"))) {
      expect(readFileSync(join(paths.stateDir, "results", name), "utf8")).not.toContain(secret);
    }
  }, 120_000);

  it("uses an empty token when GITHUB_TOKEN is unset or empty, and says the lookups are limited", async () => {
    for (const env of [{}, { GITHUB_TOKEN: "" }]) {
      writeInput([]);
      const seen: NodePortsOptions[] = [];
      const io = capture();
      const code = await main(["run"], {
        ...io.deps,
        paths,
        installSignalHandlers: false,
        env,
        createPorts: (o) => {
          seen.push(o);
          return fakeWeb({}).ports;
        },
      });
      expect(code).toBe(0);
      expect(seen.map((o) => o.githubToken)).toEqual([""]);
      expect(io.err.join("\n")).toContain("60");
    }
  });

  it("exits 2 for invalid input before any clone", async () => {
    writeFileSync(paths.input, JSON.stringify({ selectedAt: "2026-12-03", method: "m", repos: ["bad..owner/x"] }));
    const io = capture();
    const web = fakeWeb({});
    const code = await main(["run"], { ...io.deps, paths, ports: web.ports, base: "file:///nowhere/" });
    expect(code).toBe(2);
    expect(io.err.join("\n")).toContain("repos[0]");
    expect(io.err.join("\n")).not.toContain("bad..owner");
    expect(existsSync(join(paths.stateDir, "clones"))).toBe(false);
    expect(web.requests).toEqual([]);
  });

  it("exits 2 for an unknown command or option", async () => {
    const io = capture();
    expect(await main(["dance"], { ...io.deps, paths })).toBe(2);
    expect(await main(["run", "--concurrency", "zero"], { ...io.deps, paths })).toBe(2);
    expect(await main(["publish", "--date", "2026-02-30"], { ...io.deps, paths })).toBe(2);
  });

  it("refuses to publish an empty sample", async () => {
    writeInput([]);
    const io = capture();
    expect(await main(["publish", "--date", "2026-12-04"], { ...io.deps, paths })).toBe(1);
    expect(existsSync(paths.outDir)).toBe(false);
  });

  it("refuses to publish until every repository has a result", async () => {
    writeInput(["owner/repo"]);
    const io = capture();
    expect(await main(["publish", "--date", "2026-12-04"], { ...io.deps, paths })).toBe(1);
    expect(io.err.join("\n")).toContain("0 of 1");
    expect(existsSync(paths.outDir)).toBe(false);
  });
});

describe("the whole pipeline on local bare repositories", () => {
  it("publishes totals that name no repository, owner, host or URL", async () => {
    const repos = {
      "zqowneralpha/zqrepoalpha": [
        "https://zqhostalpha.net/docs/install",
        "https://www.zqhostbravo.org/guide/start?x=1",
        "http://zqhostcharlie.io/old",
      ],
      "zqownerbravo/zqrepobravo.js": [
        "https://zqhostdelta.dev/api/v2/reference",
        "https://zqhostalpha.net/docs/install",
        "https://zqhostecho.co.uk/a/b/c",
      ],
      "zqownercharlie/zqrepocharlie": ["https://zqhostfoxtrot.app/x"],
    } as const;
    const missing = "zqownermissing/zqrepomissing";
    let base = "";
    const urls: string[] = [];
    for (const [slug, links] of Object.entries(repos)) {
      urls.push(...links);
      base = makeBareRepo(work, slug, {
        "README.md": links.map((u) => `- [link](${u})`).join("\n"),
        "docs/page.html": `<script src="${links[0]}/zqscript.js"></script>`,
        ".github/workflows/ci.yml": "jobs:\n  a:\n    steps:\n      - uses: zqactionowner/zqactionrepo@v1\n",
      });
      urls.push(`${links[0]}/zqscript.js`);
    }
    urls.push("https://github.com/zqactionowner/zqactionrepo");
    const slugs = [...Object.keys(repos), missing];
    writeInput(slugs);
    const web = fakeWeb({
      "https://zqhostalpha.net/docs/install": 200,
      "https://zqhostdelta.dev/api/v2/reference": 200,
    });

    const io = capture();
    const deps: MainDeps = { ...io.deps, paths, ports: web.ports, base, installSignalHandlers: false };
    expect(await main(["run", "--concurrency", "2"], deps)).toBe(0);
    expect(await main(["publish", "--date", "2026-12-04"], deps)).toBe(0);

    expect(readdirSync(paths.outDir).sort()).toEqual(["census.json", "census.md"]);
    const json = readFileSync(join(paths.outDir, "census.json"), "utf8");
    const markdown = readFileSync(join(paths.outDir, "census.md"), "utf8");
    const published = JSON.parse(json) as { sample: { repos: number; scanned: number; failed: number }; totals: { checked: number } };
    expect(published.sample).toMatchObject({ repos: 4, scanned: 3, failed: 1 });
    expect(published.totals.checked).toBeGreaterThan(0);

    // Every name the test used: slugs, owners, repository names, hosts, registrable names, URLs and paths.
    const needles = new Set<string>();
    for (const slug of slugs) {
      const [owner, name] = slug.split("/") as [string, string];
      needles.add(slug).add(owner).add(name);
    }
    needles.add("zqactionowner").add("zqactionrepo").add("zqscript");
    for (const u of urls) {
      const url = new URL(u);
      needles.add(u).add(url.hostname);
      // "GitHub" itself is in the fixed method and limits text.
      if (url.hostname !== "github.com") needles.add(url.hostname.replace(/^www\./, "").split(".")[0]!);
      if (url.pathname.length > 1) needles.add(url.pathname);
    }
    const printed = [...io.out, ...io.err].join("\n");
    for (const needle of needles) {
      const n = needle.toLowerCase();
      expect(json.toLowerCase(), `census.json contains ${needle}`).not.toContain(n);
      expect(markdown.toLowerCase(), `census.md contains ${needle}`).not.toContain(n);
      expect(printed.toLowerCase(), `output contains ${needle}`).not.toContain(n);
    }
    expect(json.toLowerCase()).not.toContain("zq");
    expect(markdown.toLowerCase()).not.toContain("zq");
    expect(printed.toLowerCase()).not.toContain("zq");

    // One progress line per repository, counts only.
    const lines = io.out.filter((l) => /^\d+\/\d+ done/.test(l));
    expect(lines).toHaveLength(4);
    for (const l of lines) expect(l).toMatch(/^\d+\/4 done, \d+ links? checked(, \d+ failed)?$/);

    // The per-repository state stays in the git-ignored folder.
    mkdirSync(paths.stateDir, { recursive: true });
    expect(readdirSync(join(paths.stateDir, "results"))).toHaveLength(4);
  }, 180_000);
});
