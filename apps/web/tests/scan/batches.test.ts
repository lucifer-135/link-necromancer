import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { makeBatches } from "../../lib/scan/batches";

interface T {
  key: string;
  hostKey: string;
}

const targetsArb = fc
  .array(fc.constantFrom("a.example", "b.example", "c.example", "d.example", "e.example"), {
    maxLength: 200,
  })
  .map((hosts) => hosts.map((hostKey, i): T => ({ key: `k${i}`, hostKey })));

describe("makeBatches", () => {
  it("property 1: partition, plan order, at most 20 per batch and 4 per host", () => {
    fc.assert(
      fc.property(targetsArb, (targets) => {
        const batches = makeBatches(targets, 20, 4);
        const seen = batches.flat();
        expect(seen).toHaveLength(targets.length);
        expect(new Set(seen.map((t) => t.key)).size).toBe(targets.length);
        const index = new Map(targets.map((t, i) => [t.key, i]));
        for (const b of batches) {
          expect(b.length).toBeGreaterThan(0);
          expect(b.length).toBeLessThanOrEqual(20);
          const perHost = new Map<string, number>();
          for (const t of b) perHost.set(t.hostKey, (perHost.get(t.hostKey) ?? 0) + 1);
          for (const n of perHost.values()) expect(n).toBeLessThanOrEqual(4);
          const order = b.map((t) => index.get(t.key) ?? -1);
          expect(order).toEqual([...order].sort((x, y) => x - y));
        }
      }),
      { numRuns: 300 },
    );
  });

  it("places a target in the first open batch with room for its host", () => {
    const targets: T[] = [
      ...Array.from({ length: 5 }, (_, i) => ({ key: `a${i}`, hostKey: "a" })),
      { key: "b0", hostKey: "b" },
    ];
    const batches = makeBatches(targets, 20, 4);
    expect(batches.map((b) => b.map((t) => t.key))).toEqual([
      ["a0", "a1", "a2", "a3", "b0"],
      ["a4"],
    ]);
  });

  it("starts a new batch when the open one is full", () => {
    const targets: T[] = Array.from({ length: 25 }, (_, i) => ({ key: `k${i}`, hostKey: `h${i}` }));
    const batches = makeBatches(targets, 20, 4);
    expect(batches.map((b) => b.length)).toEqual([20, 5]);
  });

  it("returns no batches for no targets", () => {
    expect(makeBatches([], 20, 4)).toEqual([]);
  });
});
