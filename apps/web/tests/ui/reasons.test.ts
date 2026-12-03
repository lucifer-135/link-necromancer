import { describe, expect, it } from "vitest";
import { REASON_CODE_VERDICT, type ReasonCode } from "@link-necromancer/core/pure";
import { REASON_LABELS, reasonLabel } from "../../lib/ui/reasons";

// Core's own runtime table of every ReasonCode.
const CODES = Object.keys(REASON_CODE_VERDICT) as ReasonCode[];

describe("reason labels", () => {
  it("has exactly one non-empty label per ReasonCode and nothing else", () => {
    expect(Object.keys(REASON_LABELS).sort()).toEqual([...CODES].sort());
    for (const c of CODES) {
      expect(typeof REASON_LABELS[c]).toBe("string");
      expect(REASON_LABELS[c].trim().length).toBeGreaterThan(0);
      expect(reasonLabel(c)).toBe(REASON_LABELS[c]);
    }
  });

  it("gives each code a distinct label", () => {
    const labels = CODES.map((c) => REASON_LABELS[c]);
    expect(new Set(labels).size).toBe(labels.length);
  });

  it("uses the design wording for the header examples", () => {
    expect(REASON_LABELS["domain-reregistered"]).toBe("domain changed hands");
    expect(REASON_LABELS["http-404"]).toBe("page gone");
  });

  it("never calls an unknown-code page gone or dead", () => {
    for (const c of [
      "http-403",
      "http-429",
      "http-999",
      "http-5xx",
      "timeout",
      "tls-error",
      "skipped",
    ] as const) {
      expect(REASON_LABELS[c]).not.toMatch(/gone|dead|nothing/i);
    }
  });
});
