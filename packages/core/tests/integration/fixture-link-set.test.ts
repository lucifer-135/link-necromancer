/**
 * The fixture link set (fixtures/core/fixture-link-set.json): one entry per
 * recorded scenario with the verdict a person expects for it. Running every
 * entry offline must give that verdict, and the false dead rate (live links
 * reported as vampire, ghost or zombie) must stay under the 2 % target.
 *
 * This set is offline and synthetic. The hand-confirmed labelled list of
 * real links is a different list, in tools/accuracy.
 */

import { describe, expect, it } from "vitest";
import { VERDICT_PRECEDENCE, type Verdict } from "../../src/verdicts.js";
import { loadScenarios, readJson } from "./support/fixture-net.js";
import { runScenario } from "./support/run-scenario.js";

interface LinkSetEntry {
  scenario: string;
  url: string;
  expected: Verdict;
}

const DEAD: ReadonlySet<Verdict> = new Set(["vampire", "ghost", "zombie"]);
const FALSE_DEAD_TARGET = 0.02;

function parseLinkSet(value: unknown): LinkSetEntry[] {
  if (
    typeof value !== "object" ||
    value === null ||
    !("entries" in value) ||
    !Array.isArray(value.entries)
  ) {
    throw new Error("fixture-link-set.json: expected { entries: [...] }");
  }
  return value.entries.map((e: unknown, i: number) => {
    const entry = e as Partial<LinkSetEntry>;
    if (
      typeof entry.scenario !== "string" ||
      typeof entry.url !== "string" ||
      !(VERDICT_PRECEDENCE as readonly unknown[]).includes(entry.expected)
    ) {
      throw new Error(`fixture-link-set.json: entry ${i} is malformed`);
    }
    return entry as LinkSetEntry;
  });
}

const entries = parseLinkSet(readJson("core", "fixture-link-set.json"));
const scenarios = new Map(loadScenarios().map((s) => [s.name, s]));

describe("fixture link set", () => {
  it("has exactly one entry per scenario, with the scenario's URL and verdict", () => {
    expect(entries.map((e) => e.scenario).sort()).toEqual([...scenarios.keys()].sort());
    for (const e of entries) {
      const s = scenarios.get(e.scenario)!;
      expect(e.url, e.scenario).toBe(s.url);
      expect(e.expected, e.scenario).toBe(s.expect.verdict);
    }
  });

  it(
    "every entry gets its expected verdict and the false dead rate is under 2 %",
    { timeout: 120_000 },
    async () => {
      const results = await Promise.all(
        entries.map(async (e) => {
          const run = await runScenario(scenarios.get(e.scenario)!);
          try {
            return { entry: e, actual: run.finding.verdict };
          } finally {
            await run.net.close();
          }
        }),
      );

      const mismatches = results
        .filter((r) => r.actual !== r.entry.expected)
        .map((r) => r.entry.scenario);
      expect(mismatches).toEqual([]);

      const live = results.filter((r) => !DEAD.has(r.entry.expected));
      const falseDead = live.filter((r) => DEAD.has(r.actual));
      expect(live.length).toBeGreaterThan(0);
      expect(falseDead.length / live.length).toBeLessThan(FALSE_DEAD_TARGET);
    },
  );
});
