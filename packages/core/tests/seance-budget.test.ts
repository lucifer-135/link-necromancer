/**
 * Tests for src/seance/budget.ts: Phase B séance budget allocation (R8.9, R8.10).
 */

import { describe, it, expect } from "vitest";
import * as fc from "fast-check";
import { DEFAULT_SEANCE_MAX_LINKS, allocateSeanceBudget } from "../src/seance/budget.js";

interface Item {
  id: string;
  reRegistrationSignal: boolean;
  linkedAt: Date;
}

function item(id: string, linkedAt: string, reRegistrationSignal = false): Item {
  return { id, linkedAt: new Date(linkedAt), reRegistrationSignal };
}

describe("allocateSeanceBudget", () => {
  it("puts re-registration signals first, then the oldest linkedAt", () => {
    const eligible = [
      item("new", "2023-01-01"),
      item("old", "2015-01-01"),
      item("rereg-new", "2022-01-01", true),
      item("mid", "2019-01-01"),
      item("rereg-old", "2018-01-01", true),
    ];
    const { selected, skippedCount } = allocateSeanceBudget(eligible, { maxLinks: 10 });
    expect(selected.map((i) => i.id)).toEqual(["rereg-old", "rereg-new", "old", "mid", "new"]);
    expect(skippedCount).toBe(0);
  });

  it("caps at seance.maxLinks and reports how many were left out", () => {
    const eligible = [
      item("a", "2020-01-01"),
      item("b", "2016-01-01"),
      item("c", "2021-01-01", true),
      item("d", "2018-01-01"),
    ];
    const result = allocateSeanceBudget(eligible, { maxLinks: 2 });
    expect(result.selected.map((i) => i.id)).toEqual(["c", "b"]);
    expect(result.skipped.map((i) => i.id)).toEqual(["d", "a"]);
    expect(result.skippedCount).toBe(2);
  });

  it("defaults maxLinks to 100", () => {
    expect(DEFAULT_SEANCE_MAX_LINKS).toBe(100);
    const eligible = Array.from({ length: 130 }, (_, n) => item(`u${n}`, new Date(Date.UTC(2010, 0, 1 + n)).toISOString()));
    const result = allocateSeanceBudget(eligible, {});
    expect(result.selected).toHaveLength(100);
    expect(result.skippedCount).toBe(30);
    expect(result.selected[0]?.id).toBe("u0");
  });

  it("maxLinks 0 skips everything; negative and fractional values are clamped down", () => {
    const eligible = [item("a", "2020-01-01"), item("b", "2019-01-01")];
    expect(allocateSeanceBudget(eligible, { maxLinks: 0 }).skippedCount).toBe(2);
    expect(allocateSeanceBudget(eligible, { maxLinks: -5 }).skippedCount).toBe(2);
    expect(allocateSeanceBudget(eligible, { maxLinks: 1.9 }).selected.map((i) => i.id)).toEqual(["b"]);
  });

  it("selects nothing and skips nothing when séance is disabled", () => {
    const result = allocateSeanceBudget([item("a", "2020-01-01")], { enabled: false, maxLinks: 5 });
    expect(result.selected).toEqual([]);
    expect(result.skippedCount).toBe(0);
  });

  it("sorts invalid dates last and keeps input order on ties", () => {
    const eligible = [
      { id: "bad", linkedAt: new Date("nope"), reRegistrationSignal: false },
      item("tie1", "2019-01-01"),
      item("tie2", "2019-01-01"),
    ];
    expect(allocateSeanceBudget(eligible, {}).selected.map((i) => i.id)).toEqual(["tie1", "tie2", "bad"]);
  });

  it("does not mutate its input", () => {
    const eligible = [item("b", "2020-01-01"), item("a", "2010-01-01")];
    allocateSeanceBudget(eligible, { maxLinks: 1 });
    expect(eligible.map((i) => i.id)).toEqual(["b", "a"]);
  });

  it("partitions the input: selected + skipped is a permutation, size capped, priorities respected", () => {
    fc.assert(
      fc.property(
        fc.array(fc.record({ signal: fc.boolean(), day: fc.integer({ min: 0, max: 5000 }) }), { maxLength: 40 }),
        fc.integer({ min: 0, max: 50 }),
        (rows, maxLinks) => {
          const eligible = rows.map((r, n) => ({
            id: String(n),
            reRegistrationSignal: r.signal,
            linkedAt: new Date(Date.UTC(2000, 0, 1) + r.day * 86_400_000),
          }));
          const { selected, skipped, skippedCount } = allocateSeanceBudget(eligible, { maxLinks });
          expect(selected.length).toBe(Math.min(maxLinks, eligible.length));
          expect(skippedCount).toBe(skipped.length);
          expect([...selected, ...skipped].map((i) => i.id).sort()).toEqual(eligible.map((i) => i.id).sort());
          // Every selected item ranks at or above every skipped item.
          for (const s of selected) {
            for (const k of skipped) {
              if (s.reRegistrationSignal !== k.reRegistrationSignal) {
                expect(s.reRegistrationSignal).toBe(true);
              } else {
                expect(s.linkedAt.getTime()).toBeLessThanOrEqual(k.linkedAt.getTime());
              }
            }
          }
        },
      ),
    );
  });
});
