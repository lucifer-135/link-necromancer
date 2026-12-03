import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { loadCensus, parseCensus } from "../../lib/landing/census";

/** The shape `census publish` writes (tools/census/src/publish.ts), with made-up test values. */
function published(over: { totals?: Record<string, unknown>; sample?: Record<string, unknown>; [k: string]: unknown } = {}) {
  const { totals, sample, ...rest } = over;
  return {
    censusVersion: 1,
    date: "2027-01-15",
    engineVersion: "0.0.1",
    limits: ["Unknown means the site blocked or did not answer, and is not counted as dead."],
    methodology: { driftMeasured: false, historyChecked: true, maxUrlsPerRepo: 100, sampling: "lowest SHA-256 of repo and URL" },
    sample: { failed: 2, method: "Test sample.", repos: 10, scanned: 8, selectedAt: "2027-01-14", ...sample },
    totals: {
      checked: 400,
      dead: 37,
      byVerdict: { vampire: 3, ghost: 20, zombie: 14, wanderer: 50, alive: 290, unknown: 23 },
      byReason: {},
      neverCaptured: 4,
      ownerLookupFailed: 0,
      reposWithDead: 6,
      reposWithVampire: 2,
      runsCode: { checked: 12, dead: 1, byKind: {} },
      uniqueUrlsSeen: 410,
      ...totals,
    },
    ...rest,
  };
}

const dir = mkdtempSync(join(tmpdir(), "landing-census-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("parseCensus", () => {
  it("reads the published totals, the date and the sample size", () => {
    expect(parseCensus(published())).toEqual({
      date: "2027-01-15",
      repos: 10,
      scanned: 8,
      checked: 400,
      dead: 37,
      vampire: 3,
      reposWithDead: 6,
    });
  });

  it.each([
    ["another version", { censusVersion: 2 }],
    ["a date that is not a day", { date: "2027-02-30" }],
    ["no link checked", { totals: { checked: 0 } }],
    ["no repository scanned", { sample: { scanned: 0 } }],
    ["more dead than checked", { totals: { dead: 401 } }],
    ["more vampires than dead", { totals: { byVerdict: { vampire: 38, ghost: 0, zombie: 0, wanderer: 0, alive: 0, unknown: 0 } } }],
    ["a fraction", { totals: { dead: 1.5 } }],
    ["a negative count", { totals: { reposWithDead: -1 } }],
    ["more repositories with a dead link than scanned", { totals: { reposWithDead: 9 } }],
    ["more scanned than in the sample", { sample: { scanned: 11 } }],
  ])("refuses %s", (_name, over) => {
    expect(parseCensus(published(over))).toBeUndefined();
  });

  it("refuses values that are not a census at all", () => {
    for (const x of [null, 3, "census", [], {}]) expect(parseCensus(x)).toBeUndefined();
  });
});

describe("loadCensus", () => {
  it("gives nothing when the file does not exist, so the section is left out", () => {
    expect(loadCensus(join(dir, "missing", "census.json"))).toBeUndefined();
  });

  it("gives nothing for a file that is not JSON", () => {
    const path = join(dir, "broken.json");
    writeFileSync(path, "{ not json");
    expect(loadCensus(path)).toBeUndefined();
  });

  it("reads a published file", () => {
    const path = join(dir, "census.json");
    writeFileSync(path, JSON.stringify(published()));
    expect(loadCensus(path)?.checked).toBe(400);
  });

  it("never creates the file", () => {
    const path = join(dir, "absent.json");
    loadCensus(path);
    expect(loadCensus(path)).toBeUndefined();
  });
});
