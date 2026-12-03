import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { Finding } from "@link-necromancer/core/pure";
import { REASON_CODE_VERDICT, type ReasonCode } from "@link-necromancer/core/pure";
import type { ArchiveFacts } from "../../lib/api-types";
import { isDeadVerdict, noArchiveRecord } from "../../lib/compare/archive-facts";

function finding(reasonCode: ReasonCode): Finding {
  return {
    canonicalUrl: "https://old.example.org/page",
    fragment: undefined,
    occurrences: [],
    verdict: REASON_CODE_VERDICT[reasonCode],
    reasonCode,
    confidence: 0.9,
    unverified: false,
    evidence: {},
    fixes: [],
    candidates: [],
    reRegistrationSignal: false,
  };
}

const NO_CAPTURE: ArchiveFacts = { status: "ok" };
const CAPTURED: ArchiveFacts = { status: "ok", newest: { timestamp: "20210602000000", status: 200 } };
const UNAVAILABLE: ArchiveFacts = { status: "unavailable" };

const reasonArb = fc.constantFrom(...(Object.keys(REASON_CODE_VERDICT) as ReasonCode[]));
const archiveArb = fc.option(
  fc.oneof(
    fc.constant<ArchiveFacts>(UNAVAILABLE),
    fc.constant<ArchiveFacts>(NO_CAPTURE),
    fc.record({
      timestamp: fc.stringMatching(/^\d{14}$/),
      status: fc.constantFrom(200, 301, 404, 500),
    }).map((newest): ArchiveFacts => ({ status: "ok", newest })),
  ),
  { nil: undefined },
);
const flagArb = fc.option(fc.boolean(), { nil: undefined });

describe("isDeadVerdict", () => {
  it("is true for vampire, ghost and zombie only", () => {
    expect(["vampire", "ghost", "zombie", "wanderer", "alive", "unknown"].filter((v) => isDeadVerdict(v as Finding["verdict"]))).toEqual([
      "vampire",
      "ghost",
      "zombie",
    ]);
  });
});

describe("noArchiveRecord", () => {
  it("is true for a dead verdict when a successful query found no capture", () => {
    expect(noArchiveRecord(finding("http-404"), NO_CAPTURE)).toBe(true);
    expect(noArchiveRecord(finding("domain-available"), NO_CAPTURE)).toBe(true);
    expect(noArchiveRecord(finding("soft-404"), NO_CAPTURE)).toBe(true);
  });

  it("is false when a capture exists, whatever its status", () => {
    expect(noArchiveRecord(finding("http-404"), CAPTURED)).toBe(false);
    expect(noArchiveRecord(finding("http-404"), { status: "ok", newest: { timestamp: "20200101000000", status: 404 } })).toBe(false);
  });

  it("is false when the archive was unavailable or not asked", () => {
    expect(noArchiveRecord(finding("http-404"), UNAVAILABLE)).toBe(false);
    expect(noArchiveRecord(finding("http-404"), undefined)).toBe(false);
  });

  it("is false for wanderer, alive and unknown verdicts", () => {
    for (const code of ["permanent-redirect", "https-upgrade", "ok", "http-403", "timeout", "skipped"] as const) {
      expect(noArchiveRecord(finding(code), NO_CAPTURE, true), code).toBe(false);
    }
  });

  describe("core flag wins when present", () => {
    it("a core 'never captured' gives true without a web query", () => {
      expect(noArchiveRecord(finding("http-410"), undefined, true)).toBe(true);
    });

    it("a core 'captured' gives false even when the web query found nothing", () => {
      expect(noArchiveRecord(finding("http-410"), NO_CAPTURE, false)).toBe(false);
    });

    it("a failed web query still never produces the sentence", () => {
      expect(noArchiveRecord(finding("http-410"), UNAVAILABLE, true)).toBe(false);
    });
  });

  it("property 11: false whenever the archive is unavailable, a capture exists, or the verdict is not dead", () => {
    fc.assert(
      fc.property(reasonArb, archiveArb, flagArb, (code, archive, flag) => {
        const f = finding(code);
        const result = noArchiveRecord(f, archive, flag);
        if (archive?.status === "unavailable") expect(result).toBe(false);
        if (archive?.status === "ok" && archive.newest !== undefined) expect(result).toBe(false);
        if (!isDeadVerdict(f.verdict)) expect(result).toBe(false);
        // Only proof gives true: a core flag or a successful empty query.
        if (result) expect(flag === true || (archive?.status === "ok" && archive.newest === undefined)).toBe(true);
      }),
    );
  });
});
