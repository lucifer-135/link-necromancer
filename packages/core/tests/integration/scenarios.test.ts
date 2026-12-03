/**
 * Offline integration tests over the recorded scenarios in
 * fixtures/core/scenarios/ (core-engine task 19). Each scenario's link goes
 * through `scan()` with fixture ports and must get the recorded verdict,
 * reason code, confidence and evidence, with no unrecorded request and no
 * live network access.
 */

import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { REASON_CODE_VERDICT, VERDICT_PRECEDENCE, type ReasonCode } from "../../src/verdicts.js";
import { loadScenarios, type Scenario } from "./support/fixture-net.js";
import { runScenario } from "./support/run-scenario.js";

const scenarios = loadScenarios();
const byName = new Map(scenarios.map((s) => [s.name, s]));

/** Reason codes with their own scenario; `ok` is covered by alive-ok. */
const ALL_REASON_CODES = Object.keys(REASON_CODE_VERDICT) as ReasonCode[];

let fetchSpy: MockInstance<typeof globalThis.fetch>;

beforeEach(() => {
  fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    throw new Error(`live fetch attempted: ${String(input)}`);
  });
});

afterEach(() => {
  expect(fetchSpy).not.toHaveBeenCalled();
  fetchSpy.mockRestore();
});

describe("scenario coverage", () => {
  it("has at least one scenario per verdict", () => {
    for (const verdict of VERDICT_PRECEDENCE) {
      expect(
        scenarios.some((s) => s.expect.verdict === verdict),
        verdict,
      ).toBe(true);
    }
  });

  it("has a scenario for every reason code", () => {
    const covered = new Set(scenarios.map((s) => s.expect.reasonCode));
    expect(ALL_REASON_CODES.filter((c) => !covered.has(c))).toEqual([]);
  });

  it("has the séance, re-registration and resurrection scenarios", () => {
    for (const name of [
      "seance-high-drift",
      "seance-low-drift",
      "vampire-reregistered-verified",
      "vampire-reregistered-unverified",
      "resurrection-live-redirect",
      "resurrection-snapshot-pin",
    ]) {
      expect(byName.has(name), name).toBe(true);
    }
  });

  it("explains every scenario whose names are chosen to be unregistrable", () => {
    for (const name of ["vampire-domain-available", "vampire-namespace-available"]) {
      const note = byName.get(name)?.note ?? "";
      expect(note, name).toMatch(/register/i);
    }
  });
});

function checkScenario(s: Scenario): void {
  it(`${s.name}: ${s.expect.verdict}/${s.expect.reasonCode}`, { timeout: 20_000 }, async () => {
    const run = await runScenario(s);
    try {
      const { finding, net } = run;
      const e = s.expect;
      expect(net.misses).toEqual([]);
      expect(finding.verdict).toBe(e.verdict);
      expect(finding.reasonCode).toBe(e.reasonCode);
      expect(finding.confidence).toBeCloseTo(e.confidence, 3);
      expect(finding.unverified).toBe(e.unverified ?? false);
      if (e.evidence) {
        const evidence: unknown = JSON.parse(JSON.stringify(finding.evidence));
        expect(evidence).toMatchObject(e.evidence);
      }
      if (e.drift) {
        const drift = finding.evidence.seance?.drift;
        expect(drift).toBeTypeOf("number");
        if (e.drift.min !== undefined) expect(drift).toBeGreaterThanOrEqual(e.drift.min);
        if (e.drift.max !== undefined) expect(drift).toBeLessThan(e.drift.max);
      }
      if (e.attempts !== undefined) {
        expect(net.requests.filter((u) => u === finding.canonicalUrl)).toHaveLength(e.attempts);
      }
      expect(finding.occurrences).toHaveLength(1);
    } finally {
      await run.net.close();
    }
  });
}

describe("recorded scenarios", () => {
  for (const s of scenarios) checkScenario(s);
});

describe("network isolation", () => {
  it("an SSRF-blocked host makes no HTTP request at all", async () => {
    const s = byName.get("unknown-skipped-ssrf")!;
    const run = await runScenario(s);
    try {
      expect(run.net.requests).toEqual([]);
      expect(run.finding.evidence.ssrfRejected).toBe(true);
    } finally {
      await run.net.close();
    }
  });

  it("an unrecorded request is reported as a miss and never reaches the network", async () => {
    const base = byName.get("alive-ok")!;
    const s: Scenario = { ...base, name: "alive-ok", http: [] };
    const run = await runScenario(s);
    try {
      expect(run.net.misses.length).toBeGreaterThan(0);
      expect(run.finding.verdict).toBe("unknown");
    } finally {
      await run.net.close();
    }
  });
});
