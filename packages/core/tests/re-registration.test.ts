/**
 * Tests for src/check/re-registration.ts: the re-registration signal (Step 8),
 * the Phase C resolution table, and applySeance.
 */

import { describe, it, expect } from "vitest";
import * as fc from "fast-check";
import {
  applySeance,
  checkReRegistration,
  compareRegistration,
  earliestLinkedAt,
  parseCdxTimestamp,
  reRegistrationCandidate,
  seanceConfidence,
} from "../src/check/re-registration.js";
import type { RdapClient, RdapResult } from "../src/ports/rdap.js";
import type { Finding, Occurrence, SeanceResult, VerdictCandidate } from "../src/types.js";

// ── Fixtures ──────────────────────────────────────────────────────────────────

const LINKED_AT = new Date("2018-06-01T00:00:00Z");
const AFTER = new Date("2021-02-01T00:00:00Z");
const BEFORE = new Date("2010-02-01T00:00:00Z");

function registered(date: Date | null): RdapResult {
  return { status: "registered", registrationDate: date, expirationDate: null, nameservers: [] };
}

function rdapStub(result: RdapResult | Error) {
  const calls: string[] = [];
  const rdap: RdapClient = {
    async lookup(domain) {
      calls.push(domain);
      if (result instanceof Error) throw result;
      return result;
    },
  };
  return { rdap, calls };
}

function occurrence(linkedAt: Date | undefined): Occurrence {
  return {
    url: "https://docs.acme.dev/guide",
    rawUrl: "https://docs.acme.dev/guide",
    canonicalUrl: "https://docs.acme.dev/guide",
    fragment: undefined,
    file: "README.md",
    line: 1,
    col: 1,
    byteRange: { start: 0, end: 27 },
    nodeRange: { start: 0, end: 27 },
    kind: "inline-link",
    linkText: "guide",
    linkedAt,
  };
}

const REREG_UNVERIFIED: VerdictCandidate = {
  verdict: "vampire",
  reasonCode: "domain-reregistered",
  confidence: 0.6,
};
const PARKED: VerdictCandidate = { verdict: "vampire", reasonCode: "parked", confidence: 0.9 };

function finding(overrides: Partial<Finding> = {}): Finding {
  return {
    canonicalUrl: "https://docs.acme.dev/guide",
    fragment: undefined,
    occurrences: [occurrence(LINKED_AT)],
    verdict: "alive",
    reasonCode: "ok",
    confidence: 1,
    unverified: false,
    evidence: { httpStatus: 200 },
    fixes: [],
    candidates: [],
    reRegistrationSignal: false,
    ...overrides,
  };
}

function rereggedFinding(extra: VerdictCandidate[] = []): Finding {
  return finding({
    verdict: "vampire",
    reasonCode: "domain-reregistered",
    confidence: 0.6,
    unverified: true,
    candidates: [REREG_UNVERIFIED, ...extra],
    reRegistrationSignal: true,
  });
}

/** Séance result whose snapshot sits `daysAfter` days after LINKED_AT. */
function seance(drift: number, daysAfter = 0): SeanceResult {
  const at = new Date(LINKED_AT.getTime() + daysAfter * 86_400_000);
  const ts = at.toISOString().replace(/[-:T]/g, "").slice(0, 14);
  return {
    ran: true,
    evidence: {
      snapshotTimestamp: ts,
      snapshotUrl: `https://web.archive.org/web/${ts}id_/https://docs.acme.dev/guide`,
      drift,
      liveText: "live",
      archiveText: "archive",
      wordDiff: "",
    },
  };
}

const NOT_RUN: SeanceResult = { ran: false };

// ── Signal detection ──────────────────────────────────────────────────────────

describe("compareRegistration", () => {
  it("registration after linkedAt -> signal", () => {
    const r = compareRegistration(LINKED_AT, registered(AFTER));
    expect(r.signal).toBe(true);
    expect(r.evidence).toEqual({ rdapRegistrationDate: AFTER });
  });

  it("registration before or at linkedAt -> no signal", () => {
    expect(compareRegistration(LINKED_AT, registered(BEFORE)).signal).toBe(false);
    expect(compareRegistration(LINKED_AT, registered(new Date(LINKED_AT))).signal).toBe(false);
  });

  it("registrationDate null -> check skipped", () => {
    const r = compareRegistration(LINKED_AT, registered(null));
    expect(r).toEqual({ signal: false, evidence: {} });
  });

  it("linkedAt unknown -> no signal", () => {
    expect(compareRegistration(undefined, registered(AFTER)).signal).toBe(false);
  });

  it.each<RdapResult>([
    { status: "notFound" },
    { status: "unsupportedTld" },
    { status: "error", message: "x" },
  ])("RDAP %o -> no signal", (rdap) => {
    expect(compareRegistration(LINKED_AT, rdap).signal).toBe(false);
  });
});

describe("checkReRegistration", () => {
  it("looks up the eTLD+1 and reports the signal", async () => {
    const s = rdapStub(registered(AFTER));
    const r = await checkReRegistration("docs.acme.dev", LINKED_AT, s);
    expect(s.calls).toEqual(["acme.dev"]);
    expect(r.signal).toBe(true);
    expect(r.evidence.rdapRegistrationDate).toEqual(AFTER);
  });

  it.each([
    ["foo.herokuapp.com", "herokuapp.com"],
    ["alice.github.io", "github.io"],
  ])("private-suffix host %s is looked up by its ICANN domain %s", async (host, etld1) => {
    const s = rdapStub(registered(BEFORE));
    const r = await checkReRegistration(host, LINKED_AT, s);
    expect(s.calls).toEqual([etld1]);
    expect(r.signal).toBe(false);
  });

  it("does not call RDAP when linkedAt is unknown", async () => {
    const s = rdapStub(registered(AFTER));
    const r = await checkReRegistration("docs.acme.dev", undefined, s);
    expect(s.calls).toEqual([]);
    expect(r.signal).toBe(false);
  });

  it("a throwing RDAP client gives no signal", async () => {
    const r = await checkReRegistration("docs.acme.dev", LINKED_AT, rdapStub(new Error("down")));
    expect(r).toEqual({ signal: false, evidence: {} });
  });
});

describe("earliestLinkedAt", () => {
  it("returns the earliest known date and ignores unknown ones", () => {
    const d = earliestLinkedAt([occurrence(AFTER), occurrence(undefined), occurrence(LINKED_AT)]);
    expect(d).toEqual(LINKED_AT);
  });

  it("returns undefined when no date is known", () => {
    expect(earliestLinkedAt([occurrence(undefined)])).toBeUndefined();
    expect(earliestLinkedAt([])).toBeUndefined();
  });
});

// ── Resolution table ──────────────────────────────────────────────────────────

describe("reRegistrationCandidate (Phase C table)", () => {
  it("drift >= 0.8 -> domain-reregistered 0.9 verified", () => {
    expect(reRegistrationCandidate(seance(0.8))).toEqual({
      candidate: { verdict: "vampire", reasonCode: "domain-reregistered", confidence: 0.9 },
      unverified: false,
    });
  });

  it("drift < 0.8 -> no vampire candidate", () => {
    expect(reRegistrationCandidate(seance(0.79))).toBeUndefined();
  });

  it("séance not run -> domain-reregistered 0.6 unverified", () => {
    expect(reRegistrationCandidate(NOT_RUN)).toEqual({ candidate: REREG_UNVERIFIED, unverified: true });
  });

  it("ran: true without evidence counts as not run", () => {
    expect(reRegistrationCandidate({ ran: true })?.unverified).toBe(true);
  });
});

// ── Séance confidence ─────────────────────────────────────────────────────────

describe("seanceConfidence and parseCdxTimestamp", () => {
  it("parses CDX timestamps as UTC", () => {
    expect(parseCdxTimestamp("20180601123045")).toEqual(new Date("2018-06-01T12:30:45Z"));
    expect(parseCdxTimestamp("2018")).toBeUndefined();
    expect(parseCdxTimestamp("20181399000000")).toBeUndefined();
  });

  it("is 0.8 at drift 0.6 with closeness 1, 1.0 at drift 1", () => {
    expect(seanceConfidence(0.6, LINKED_AT, "20180601000000")).toBeCloseTo(0.8);
    expect(seanceConfidence(1, LINKED_AT, "20180601000000")).toBeCloseTo(1);
  });

  it("closeness falls linearly to 0 at 365 days either side", () => {
    expect(seanceConfidence(1, LINKED_AT, "20190601000000")).toBeCloseTo(0.5);
    expect(seanceConfidence(1, LINKED_AT, "20170601000000")).toBeCloseTo(0.5);
    const half = new Date(LINKED_AT.getTime() + 182.5 * 86_400_000);
    const ts = half.toISOString().replace(/[-:T]/g, "").slice(0, 14);
    expect(seanceConfidence(1, LINKED_AT, ts)).toBeCloseTo(0.75, 3);
  });

  it("is 0.5 when linkedAt or the timestamp is unknown", () => {
    expect(seanceConfidence(1, undefined, "20180601000000")).toBe(0.5);
    expect(seanceConfidence(1, LINKED_AT, "bad")).toBe(0.5);
  });
});

// ── applySeance ───────────────────────────────────────────────────────────────

describe("applySeance", () => {
  it("re-registration + drift >= 0.8 -> vampire/domain-reregistered 0.9 verified", () => {
    const out = applySeance(rereggedFinding(), seance(0.9), {});
    expect(out).toMatchObject({
      verdict: "vampire",
      reasonCode: "domain-reregistered",
      confidence: 0.9,
      unverified: false,
    });
    expect(out.evidence.seance?.drift).toBe(0.9);
    expect(out.candidates).toContainEqual({
      verdict: "zombie",
      reasonCode: "content-drift",
      confidence: expect.closeTo(0.95, 5),
    });
  });

  it("re-registration + 0.6 <= drift < 0.8 -> vampire removed, zombie/content-drift", () => {
    const out = applySeance(rereggedFinding(), seance(0.7, 73), {});
    expect(out.verdict).toBe("zombie");
    expect(out.reasonCode).toBe("content-drift");
    // closeness = 1 - 73/365 = 0.8 → 0.5 + 0.5 * 0.7 * 0.8
    expect(out.confidence).toBeCloseTo(0.78);
    expect(out.unverified).toBe(false);
    expect(out.candidates.some((c) => c.reasonCode === "domain-reregistered")).toBe(false);
  });

  it("re-registration + drift < 0.6 -> alive/ok", () => {
    const out = applySeance(rereggedFinding(), seance(0.3), {});
    expect(out).toMatchObject({ verdict: "alive", reasonCode: "ok", confidence: 1, unverified: false });
  });

  it("re-registration + séance not run -> domain-reregistered 0.6 unverified", () => {
    const out = applySeance(rereggedFinding(), NOT_RUN, {});
    expect(out).toMatchObject({
      verdict: "vampire",
      reasonCode: "domain-reregistered",
      confidence: 0.6,
      unverified: true,
    });
    expect(out.evidence.seance).toBeUndefined();
  });

  it("parked wins over domain-reregistered and clears unverified", () => {
    const out = applySeance(rereggedFinding([PARKED]), NOT_RUN, {});
    expect(out).toMatchObject({ verdict: "vampire", reasonCode: "parked", confidence: 0.9, unverified: false });
  });

  it("parked survives low drift", () => {
    const out = applySeance(rereggedFinding([PARKED]), seance(0.2), {});
    expect(out.reasonCode).toBe("parked");
  });

  it("parked wins even with drift >= 0.8", () => {
    const out = applySeance(rereggedFinding([PARKED]), seance(0.95), {});
    expect(out.reasonCode).toBe("parked");
    expect(out.unverified).toBe(false);
  });

  it("no signal: drift at the threshold -> zombie/content-drift 0.8", () => {
    const out = applySeance(finding(), seance(0.6), {});
    expect(out.verdict).toBe("zombie");
    expect(out.reasonCode).toBe("content-drift");
    expect(out.confidence).toBeCloseTo(0.8);
  });

  it("no signal: drift just below the threshold -> alive", () => {
    const out = applySeance(finding(), seance(0.59), {});
    expect(out.verdict).toBe("alive");
    expect(out.evidence.seance?.drift).toBe(0.59);
  });

  it("honours seance.driftThreshold from config", () => {
    const out = applySeance(finding(), seance(0.5), { seance: { driftThreshold: 0.4 } });
    expect(out.reasonCode).toBe("content-drift");
  });

  it("does not override a higher-precedence verdict", () => {
    const f = finding({
      verdict: "zombie",
      reasonCode: "soft-404",
      confidence: 0.85,
      candidates: [{ verdict: "zombie", reasonCode: "soft-404", confidence: 0.85 }],
    });
    const out = applySeance(f, seance(0.9), {});
    expect(out.reasonCode).toBe("soft-404");
  });

  it("never adds content-drift to a page that did not answer 200", () => {
    const f = finding({
      verdict: "unknown",
      reasonCode: "http-403",
      confidence: 0,
      evidence: { httpStatus: 403 },
      candidates: [{ verdict: "unknown", reasonCode: "http-403", confidence: 0 }],
    });
    const out = applySeance(f, seance(1), {});
    expect(out.verdict).toBe("unknown");
    expect(out.candidates.some((c) => c.reasonCode === "content-drift")).toBe(false);
  });

  it("is idempotent and does not mutate its input", () => {
    const f = rereggedFinding();
    const snapshot = structuredClone(f);
    const once = applySeance(f, seance(0.7), {});
    const twice = applySeance(once, seance(0.7), {});
    expect(f).toEqual(snapshot);
    expect(twice).toEqual(once);
  });

  it("a later ran:false keeps the earlier séance evidence (a failed archive request changes nothing)", () => {
    const withDrift = applySeance(finding(), seance(0.9), {});
    expect(withDrift.reasonCode).toBe("content-drift");
    const again = applySeance(withDrift, NOT_RUN, {});
    expect(again.reasonCode).toBe("content-drift");
    expect(again.evidence.seance).toEqual(withDrift.evidence.seance);
  });

  it("property: confirmed re-registration with drift >= 0.8 is never alive", () => {
    fc.assert(
      fc.property(
        fc.double({ min: 0.8, max: 1, noNaN: true }),
        fc.integer({ min: -365, max: 365 }),
        fc.double({ min: 0, max: 1, noNaN: true }),
        (drift, days, threshold) => {
          const out = applySeance(rereggedFinding(), seance(drift, days), {
            seance: { driftThreshold: threshold },
          });
          expect(out.verdict).toBe("vampire");
          expect(out.unverified).toBe(false);
        },
      ),
    );
  });

  it("property: confidence stays within [0, 1]", () => {
    fc.assert(
      fc.property(
        fc.double({ min: 0, max: 1, noNaN: true }),
        fc.integer({ min: -1000, max: 1000 }),
        fc.boolean(),
        (drift, days, signal) => {
          const f = signal ? rereggedFinding() : finding();
          const out = applySeance(f, seance(drift, days), {});
          expect(out.confidence).toBeGreaterThanOrEqual(0);
          expect(out.confidence).toBeLessThanOrEqual(1);
        },
      ),
    );
  });
});
