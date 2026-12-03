import type { ReasonCode, Verdict } from "@link-necromancer/core";
import { describe, expect, it } from "vitest";
import type { LabelledLink } from "../src/labels.js";
import { measure } from "../src/measure.js";

function entry(url: string, expected: Verdict): LabelledLink {
  return { url, expected, note: "test", confirmed: true };
}

function result(verdict: Verdict, reasonCode: ReasonCode) {
  return { verdict, reasonCode };
}

describe("measure", () => {
  // Five alive labels: one came back ghost, one zombie, one unknown (not dead), two alive.
  const entries = [
    entry("https://a.w3.org/1", "alive"),
    entry("https://a.w3.org/2", "alive"),
    entry("https://a.w3.org/3", "alive"),
    entry("https://a.w3.org/4", "alive"),
    entry("https://a.w3.org/5", "alive"),
    entry("https://a.w3.org/6", "ghost"),
    entry("https://a.w3.org/7", "ghost"),
    entry("https://a.w3.org/8", "wanderer"),
    entry("https://a.w3.org/9", "unknown"),
  ];
  const results = [
    result("alive", "ok"),
    result("ghost", "http-404"),
    result("zombie", "soft-404"),
    result("unknown", "http-403"),
    result("alive", "ok"),
    result("ghost", "http-404"),
    result("unknown", "timeout"),
    result("wanderer", "permanent-redirect"),
    result("unknown", "http-429"),
  ];

  it("counts alive labels that came back ghost, zombie or vampire as false dead", () => {
    const m = measure(entries, results);
    expect(m.aliveLabelled).toBe(5);
    expect(m.falseDead).toBe(2);
    expect(m.falseDeadRate).toBeCloseTo(0.4, 10);
  });

  it("gives, per verdict, the share of results with that verdict that matched the label", () => {
    const byVerdict = Object.fromEntries(measure(entries, results).perVerdict.map((v) => [v.verdict, v]));
    expect(byVerdict.alive).toEqual({ verdict: "alive", results: 2, matched: 2, share: 1 });
    expect(byVerdict.ghost).toEqual({ verdict: "ghost", results: 2, matched: 1, share: 0.5 });
    expect(byVerdict.zombie).toEqual({ verdict: "zombie", results: 1, matched: 0, share: 0 });
    expect(byVerdict.wanderer).toEqual({ verdict: "wanderer", results: 1, matched: 1, share: 1 });
    expect(byVerdict.unknown).toEqual({ verdict: "unknown", results: 3, matched: 1, share: 1 / 3 });
    expect(byVerdict.vampire).toEqual({ verdict: "vampire", results: 0, matched: 0, share: null });
  });

  it("lists verdicts in precedence order", () => {
    expect(measure(entries, results).perVerdict.map((v) => v.verdict)).toEqual([
      "vampire",
      "ghost",
      "zombie",
      "wanderer",
      "alive",
      "unknown",
    ]);
  });

  it("lists every mismatch with the label and the result", () => {
    const m = measure(entries, results);
    expect(m.mismatches).toEqual([
      { url: "https://a.w3.org/2", expected: "alive", got: "ghost", reasonCode: "http-404" },
      { url: "https://a.w3.org/3", expected: "alive", got: "zombie", reasonCode: "soft-404" },
      { url: "https://a.w3.org/4", expected: "alive", got: "unknown", reasonCode: "http-403" },
      { url: "https://a.w3.org/7", expected: "ghost", got: "unknown", reasonCode: "timeout" },
    ]);
  });

  it("gives no false dead rate when no entry is labelled alive", () => {
    const m = measure([entry("https://a.w3.org/6", "ghost")], [result("ghost", "http-404")]);
    expect(m.aliveLabelled).toBe(0);
    expect(m.falseDeadRate).toBeNull();
  });

  it("refuses a result list of a different length", () => {
    expect(() => measure(entries, results.slice(1))).toThrow(/9 entries.*8 results/);
  });
});
