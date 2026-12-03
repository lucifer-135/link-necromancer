import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { RepoResult } from "../src/aggregate.js";
import { loadDone, loadResults, resultPath, saveResult } from "../src/state.js";

const DIGEST = "a".repeat(64);
const ENGINE = "1.2.3";

function result(slug: string, overrides: Partial<RepoResult> = {}): RepoResult {
  return {
    slug,
    status: "ok",
    uniqueUrls: 3,
    checked: 2,
    findings: [
      { verdict: "ghost", reasonCode: "http-404", runsCode: [], archiveHistory: "never-captured", canonicalUrl: "https://h.com/a" },
      { verdict: "alive", reasonCode: "ok", runsCode: ["git-clone"], canonicalUrl: "https://h.com/b" },
    ],
    ...overrides,
  };
}

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "census-state-test-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("saveResult and loadDone", () => {
  it("stores one file per repository, named by the SHA-256 of the slug", async () => {
    await saveResult(dir, DIGEST, ENGINE, result("owner-q/name-q"));
    const files = readdirSync(join(dir, "results"));
    expect(files).toEqual([resultPath(dir, "owner-q/name-q").split(/[\\/]/).at(-1)]);
    expect(files[0]).toMatch(/^[0-9a-f]{64}\.json$/);
  });

  it("finds a stored result only for the same input digest and engine version", async () => {
    await saveResult(dir, DIGEST, ENGINE, result("o/r"));
    await saveResult(dir, DIGEST, ENGINE, result("p/q", { status: "failed", failure: "clone", uniqueUrls: 0, checked: 0, findings: [] }));
    expect(loadDone(dir, DIGEST, ENGINE)).toEqual(new Set(["o/r", "p/q"]));
    expect(loadDone(dir, "b".repeat(64), ENGINE)).toEqual(new Set());
    expect(loadDone(dir, DIGEST, "1.2.4")).toEqual(new Set());
  });

  it("returns an empty set when nothing was stored yet", () => {
    expect(loadDone(join(dir, "missing"), DIGEST, ENGINE)).toEqual(new Set());
  });

  it("overwrites a stale result and leaves no temporary file", async () => {
    await saveResult(dir, "b".repeat(64), ENGINE, result("o/r"));
    await saveResult(dir, DIGEST, ENGINE, result("o/r", { checked: 1 }));
    expect(readdirSync(join(dir, "results"))).toHaveLength(1);
    expect(loadResults(dir, DIGEST, ENGINE, ["o/r"])[0]?.checked).toBe(1);
  });

  it("ignores corrupt, foreign and half-written files", async () => {
    await saveResult(dir, DIGEST, ENGINE, result("o/r"));
    const results = join(dir, "results");
    writeFileSync(join(results, `${"c".repeat(64)}.json`), "{ not json");
    writeFileSync(join(results, `${"d".repeat(64)}.json.tmp`), "{}");
    writeFileSync(
      join(results, `${"e".repeat(64)}.json`),
      JSON.stringify({ digest: DIGEST, engine: ENGINE, result: { slug: "x/y", status: "weird" } }),
    );
    // A result stored under another slug's file name does not count.
    const moved = readFileSync(resultPath(dir, "o/r"), "utf8");
    writeFileSync(resultPath(dir, "z/w"), moved);
    expect(loadDone(dir, DIGEST, ENGINE)).toEqual(new Set(["o/r"]));
  });

  it("rejects a result that is not well formed before writing it", async () => {
    await expect(saveResult(dir, DIGEST, ENGINE, result("o/r", { checked: -1 }))).rejects.toThrow();
    await expect(saveResult(dir, "short", ENGINE, result("o/r"))).rejects.toThrow();
    expect(existsSync(join(dir, "results"))).toBe(false);
  });

  it("keeps the failed owner lookup mark and an engine named with a core commit", async () => {
    const engine = `1.2.3+${"0123456789abcdef".repeat(2)}01234567.dirty`;
    const marked = result("o/r", {
      findings: [{ verdict: "ghost", reasonCode: "http-404", runsCode: [], ownerLookupFailed: true, canonicalUrl: "https://github.com/a/b" }],
    });
    await saveResult(dir, DIGEST, engine, marked);
    expect(loadResults(dir, DIGEST, engine, ["o/r"])).toEqual([marked]);
    expect(loadDone(dir, DIGEST, ENGINE)).toEqual(new Set());
    const bad = JSON.parse(JSON.stringify(marked)) as { findings: Array<Record<string, unknown>> };
    bad.findings[0]!["ownerLookupFailed"] = "yes";
    await expect(saveResult(dir, DIGEST, engine, bad as unknown as RepoResult)).rejects.toThrow();
  });
});

describe("loadResults", () => {
  it("returns stored results in input order and skips repositories without one", async () => {
    await saveResult(dir, DIGEST, ENGINE, result("b/b"));
    await saveResult(dir, DIGEST, ENGINE, result("a/a"));
    const loaded = loadResults(dir, DIGEST, ENGINE, ["a/a", "c/c", "b/b"]);
    expect(loaded.map((r) => r.slug)).toEqual(["a/a", "b/b"]);
    expect(loaded[1]).toEqual(result("b/b"));
  });

  it("matches the slug exactly", async () => {
    mkdirSync(join(dir, "results"), { recursive: true });
    await saveResult(dir, DIGEST, ENGINE, result("A/B"));
    expect(loadResults(dir, DIGEST, ENGINE, ["a/b"])).toEqual([]);
  });
});
