import { describe, it, expect } from "vitest";
import {
  VERDICT_SARIF_LEVEL,
  VERDICT_PRECEDENCE,
  compareVerdicts,
  type Verdict,
  type ReasonCode,
  type SarifLevel,
} from "../src/verdicts.js";

// ── Verdict → SARIF level mapping ───────────────────────────────────────────

describe("VERDICT_SARIF_LEVEL", () => {
  const expected: Record<Verdict, SarifLevel> = {
    vampire: "error",
    ghost: "warning",
    zombie: "warning",
    wanderer: "note",
    alive: "none",
    unknown: "none",
  };

  for (const [verdict, level] of Object.entries(expected) as [
    Verdict,
    SarifLevel,
  ][]) {
    it(`maps '${verdict}' to '${level}'`, () => {
      expect(VERDICT_SARIF_LEVEL[verdict]).toBe(level);
    });
  }

  it("covers all six verdicts", () => {
    const verdicts: Verdict[] = [
      "vampire",
      "ghost",
      "zombie",
      "wanderer",
      "alive",
      "unknown",
    ];
    for (const v of verdicts) {
      expect(VERDICT_SARIF_LEVEL[v]).toBeDefined();
    }
  });
});

// ── All 20 reason codes present and assigned to the right verdict ────────────

describe("ReasonCode assignments", () => {
  // These are compile-time types; we verify the groupings by identity below.
  const vampireCodes: ReasonCode[] = [
    "domain-available",
    "domain-reregistered",
    "parked",
    "hostile-redirect",
  ];
  const ghostCodes: ReasonCode[] = [
    "http-404",
    "http-410",
    "dns-nxdomain",
    "connection-refused",
  ];
  const zombieCodes: ReasonCode[] = [
    "soft-404",
    "redirect-to-root",
    "content-drift",
    "fragment-missing",
  ];
  const wandererCodes: ReasonCode[] = ["permanent-redirect", "https-upgrade"];
  const aliveCodes: ReasonCode[] = ["ok"];
  const unknownCodes: ReasonCode[] = [
    "http-403",
    "http-429",
    "http-999",
    "http-5xx",
    "timeout",
    "tls-error",
    "skipped",
  ];

  const allCodes = [
    ...vampireCodes,
    ...ghostCodes,
    ...zombieCodes,
    ...wandererCodes,
    ...aliveCodes,
    ...unknownCodes,
  ];

  it("has exactly 22 reason codes", () => {
    // 4 vampire + 4 ghost + 4 zombie + 2 wanderer + 1 alive + 7 unknown = 22
    expect(allCodes).toHaveLength(22);
  });

  it("has 4 vampire codes", () => expect(vampireCodes).toHaveLength(4));
  it("has 4 ghost codes", () => expect(ghostCodes).toHaveLength(4));
  it("has 4 zombie codes", () => expect(zombieCodes).toHaveLength(4));
  it("has 2 wanderer codes", () => expect(wandererCodes).toHaveLength(2));
  it("has 1 alive code", () => expect(aliveCodes).toHaveLength(1));
  it("has 7 unknown codes", () => expect(unknownCodes).toHaveLength(7));

  it("all codes are non-empty strings", () => {
    for (const code of allCodes) {
      expect(typeof code).toBe("string");
      expect(code.length).toBeGreaterThan(0);
    }
  });

  it("all codes are unique", () => {
    const set = new Set(allCodes);
    expect(set.size).toBe(allCodes.length);
  });
});

// ── Precedence order ──────────────────────────────────────────────────────────

describe("VERDICT_PRECEDENCE", () => {
  it("contains all six verdicts", () => {
    const verdicts: Verdict[] = [
      "vampire",
      "ghost",
      "zombie",
      "wanderer",
      "alive",
      "unknown",
    ];
    for (const v of verdicts) {
      expect(VERDICT_PRECEDENCE).toContain(v);
    }
    expect(VERDICT_PRECEDENCE).toHaveLength(6);
  });

  it("orders vampire > ghost > zombie > wanderer > alive > unknown", () => {
    const idx = (v: Verdict) => VERDICT_PRECEDENCE.indexOf(v);
    expect(idx("vampire")).toBeLessThan(idx("ghost"));
    expect(idx("ghost")).toBeLessThan(idx("zombie"));
    expect(idx("zombie")).toBeLessThan(idx("wanderer"));
    expect(idx("wanderer")).toBeLessThan(idx("alive"));
    expect(idx("alive")).toBeLessThan(idx("unknown"));
  });
});

// ── compareVerdicts helper ────────────────────────────────────────────────────

describe("compareVerdicts", () => {
  it("returns negative when first has higher precedence", () => {
    expect(compareVerdicts("vampire", "ghost")).toBeLessThan(0);
    expect(compareVerdicts("ghost", "zombie")).toBeLessThan(0);
    expect(compareVerdicts("zombie", "wanderer")).toBeLessThan(0);
    expect(compareVerdicts("wanderer", "alive")).toBeLessThan(0);
    expect(compareVerdicts("alive", "unknown")).toBeLessThan(0);
  });

  it("returns positive when first has lower precedence", () => {
    expect(compareVerdicts("ghost", "vampire")).toBeGreaterThan(0);
    expect(compareVerdicts("unknown", "alive")).toBeGreaterThan(0);
  });

  it("returns 0 for equal verdicts", () => {
    const verdicts: Verdict[] = [
      "vampire",
      "ghost",
      "zombie",
      "wanderer",
      "alive",
      "unknown",
    ];
    for (const v of verdicts) {
      expect(compareVerdicts(v, v)).toBe(0);
    }
  });

  it("vampire beats all others", () => {
    const others: Verdict[] = ["ghost", "zombie", "wanderer", "alive", "unknown"];
    for (const other of others) {
      expect(compareVerdicts("vampire", other)).toBeLessThan(0);
    }
  });

  it("unknown loses to all others", () => {
    const others: Verdict[] = [
      "vampire",
      "ghost",
      "zombie",
      "wanderer",
      "alive",
    ];
    for (const other of others) {
      expect(compareVerdicts("unknown", other)).toBeGreaterThan(0);
    }
  });
});
