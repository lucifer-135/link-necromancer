import { NecroError } from "@link-necromancer/core";
import { DEFAULT_INCLUDE, RepoError, createGit, type NodePortsOptions } from "@link-necromancer/core/node";
import type { Ports } from "@link-necromancer/core/pure";
import { afterEach, describe, expect, it } from "vitest";
import { buildPorts, loadBaseline, loadTrustedConfig, readBlobAt, runScan } from "../../src/modes/shared.js";
import { testContext } from "../support/context.js";
import { fakeNet } from "../support/net.js";
import { tempRepo, type TempRepo } from "../support/repo.js";

let repo: TempRepo | undefined;

afterEach(() => {
  repo?.remove();
  repo = undefined;
});

const BASELINE = (fp: string) => `{\n  "version": 1,\n  "fingerprints": [\n    "${fp}"\n  ]\n}\n`;
const FP = "a".repeat(64);
const FP2 = "b".repeat(64);

describe("loadTrustedConfig", () => {
  it("reads the config from a commit with git cat-file, ignoring the working tree", async () => {
    repo = tempRepo();
    const base = repo.commit({ "necromancer.config.json": '{"failOn":"ghost"}' });
    repo.write({ "necromancer.config.json": '{"failOn":"none"}' });
    const git = createGit(repo.dir);
    const at = await loadTrustedConfig(git, base, repo.dir, "necromancer.config.json");
    expect(at.config.failOn).toBe("ghost");
    const wt = await loadTrustedConfig(git, "worktree", repo.dir, "necromancer.config.json");
    expect(wt.config.failOn).toBe("none");
  });

  it("returns the defaults when the file is missing at that commit or in the working tree", async () => {
    repo = tempRepo();
    const base = repo.commit({ "README.md": "x" });
    const git = createGit(repo.dir);
    for (const at of [base, "worktree"] as const) {
      const r = await loadTrustedConfig(git, at, repo.dir, "necromancer.config.json");
      expect(r.config.include).toEqual([...DEFAULT_INCLUDE]);
      expect(r.config.failOn).toBe("vampire");
    }
  });

  it("reads a config at a nested path and reports unknown keys as warnings", async () => {
    repo = tempRepo();
    const base = repo.commit({ "cfg/necro.json": '{"failOn":"zombie","mystery":1}' });
    const r = await loadTrustedConfig(createGit(repo.dir), base, repo.dir, "cfg/necro.json");
    expect(r.config.failOn).toBe("zombie");
    expect(r.warnings.join("\n")).toContain("mystery");
  });

  it("throws INVALID_CONFIG for an invalid config at the commit", async () => {
    repo = tempRepo();
    const base = repo.commit({ "necromancer.config.json": '{"failOn":"wanderer!"}' });
    const err = await loadTrustedConfig(createGit(repo.dir), base, repo.dir, "necromancer.config.json").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(NecroError);
    expect((err as NecroError).code).toBe("INVALID_CONFIG");
  });
});

describe("loadBaseline", () => {
  it("reads the baseline from the commit or the working tree", async () => {
    repo = tempRepo();
    const base = repo.commit({ ".necromancer/baseline.json": BASELINE(FP) });
    repo.write({ ".necromancer/baseline.json": BASELINE(FP2) });
    const git = createGit(repo.dir);
    expect([...(await loadBaseline(git, base, repo.dir))]).toEqual([FP]);
    expect([...(await loadBaseline(git, "worktree", repo.dir))]).toEqual([FP2]);
  });

  it("is empty when the file is missing", async () => {
    repo = tempRepo();
    const base = repo.commit({ "README.md": "x" });
    const git = createGit(repo.dir);
    expect((await loadBaseline(git, base, repo.dir)).size).toBe(0);
    expect((await loadBaseline(git, "worktree", repo.dir)).size).toBe(0);
  });

  it("throws BAD_BASELINE for a malformed baseline", async () => {
    repo = tempRepo();
    const base = repo.commit({ ".necromancer/baseline.json": '{"version":2,"fingerprints":[]}' });
    const err = await loadBaseline(createGit(repo.dir), base, repo.dir).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RepoError);
    expect((err as RepoError).code).toBe("BAD_BASELINE");
  });
});

describe("readBlobAt", () => {
  it("reports missing, too-large and ok blobs", async () => {
    repo = tempRepo();
    const base = repo.commit({ "a.txt": "hello" });
    const git = createGit(repo.dir);
    expect(await readBlobAt(git, base, "nope.txt", 100)).toEqual({ status: "missing" });
    expect(await readBlobAt(git, base, "a.txt", 3)).toEqual({ status: "too-large", size: 5 });
    const ok = await readBlobAt(git, base, "a.txt", 100);
    expect(ok.status === "ok" && ok.content.toString()).toBe("hello");
  });
});

describe("buildPorts", () => {
  it("passes the token, the API URL and git to the core Node ports", () => {
    const seen: NodePortsOptions[] = [];
    const fake = fakeNet().ports;
    const create = (o: NodePortsOptions): Ports => {
      seen.push(o);
      return fake;
    };
    const git = createGit(process.cwd());
    const ctx = testContext({ token: "ghs_secret", apiUrl: "https://ghe.example.com/api/v3" });
    const { ports, scheduler } = buildPorts(ctx, git, { concurrency: { global: 3, perHost: 1 } }, { create });
    expect(ports).toBe(fake);
    expect(seen).toHaveLength(1);
    expect(seen[0]!.githubToken).toBe("ghs_secret");
    expect(seen[0]!.githubBaseUrl).toBe("https://ghe.example.com/api/v3");
    expect(seen[0]!.git).toBe(git);
    expect(seen[0]!.scheduler).toBe(scheduler);
  });
});

describe("runScan", () => {
  it("scans with GITHUB_WORKSPACE as the root, so findings use workspace-relative paths", async () => {
    repo = tempRepo();
    repo.commit({ "docs/a.md": "[gone](https://acme.dev/gone)\n" });
    const net = fakeNet();
    const ctx = testContext({ workspace: repo.dir });
    const result = await runScan(ctx, ["docs/a.md"], {}, net.ports, {});
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]!.verdict).toBe("ghost");
    expect(result.findings[0]!.occurrences[0]!.file).toBe("docs/a.md");
  });

  it("applies the line filter", async () => {
    repo = tempRepo();
    repo.commit({ "a.md": "[x](https://acme.dev/x)\n[y](https://acme.dev/y)\n" });
    const net = fakeNet();
    const result = await runScan(testContext({ workspace: repo.dir }), ["a.md"], {}, net.ports, {
      lineFilter: new Set(["a.md:2"]),
    });
    expect(result.findings.map((f) => f.canonicalUrl)).toEqual(["https://acme.dev/y"]);
  });
});
