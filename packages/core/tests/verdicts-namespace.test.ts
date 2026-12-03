/**
 * Tests for the namespace-available reason code and the reason-code tables in
 * src/verdicts.ts.
 */

import { describe, it, expect } from "vitest";
import {
  NAMESPACE_AVAILABLE_CONFIDENCE,
  REASON_CODE_VERDICT,
  VAMPIRE_REASON_ORDER,
  type ReasonCode,
} from "../src/verdicts.js";

describe("namespace-available", () => {
  it("belongs to the vampire verdict", () => {
    expect(REASON_CODE_VERDICT["namespace-available"]).toBe("vampire");
  });

  it("is ordered last inside vampire", () => {
    expect(VAMPIRE_REASON_ORDER).toEqual([
      "domain-available",
      "parked",
      "hostile-redirect",
      "page-hijacked",
      "domain-reregistered",
      "namespace-available",
    ]);
  });

  it("has the fixed confidence 0.6", () => {
    expect(NAMESPACE_AVAILABLE_CONFIDENCE).toBe(0.6);
  });
});

describe("REASON_CODE_VERDICT", () => {
  it("maps every reason code to its verdict per the verdict table", () => {
    const expected: Record<ReasonCode, string> = {
      "domain-available": "vampire",
      "domain-reregistered": "vampire",
      parked: "vampire",
      "hostile-redirect": "vampire",
      "page-hijacked": "vampire",
      "namespace-available": "vampire",
      "http-404": "ghost",
      "http-410": "ghost",
      "dns-nxdomain": "ghost",
      "connection-refused": "ghost",
      "soft-404": "zombie",
      "redirect-to-root": "zombie",
      "content-drift": "zombie",
      "fragment-missing": "zombie",
      "permanent-redirect": "wanderer",
      "https-upgrade": "wanderer",
      ok: "alive",
      "http-403": "unknown",
      "http-429": "unknown",
      "http-999": "unknown",
      "http-5xx": "unknown",
      timeout: "unknown",
      "tls-error": "unknown",
      skipped: "unknown",
    };
    expect({ ...REASON_CODE_VERDICT }).toEqual(expected);
  });

  it("lists exactly the vampire codes in VAMPIRE_REASON_ORDER", () => {
    const vampires = Object.entries(REASON_CODE_VERDICT)
      .filter(([, v]) => v === "vampire")
      .map(([k]) => k)
      .sort();
    expect([...VAMPIRE_REASON_ORDER].sort()).toEqual(vampires);
  });

  it("is frozen", () => {
    expect(Object.isFrozen(REASON_CODE_VERDICT)).toBe(true);
    expect(Object.isFrozen(VAMPIRE_REASON_ORDER)).toBe(true);
  });
});
