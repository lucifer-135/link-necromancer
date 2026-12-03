import fc from "fast-check";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
import { beforeEach, describe, expect, it } from "vitest";
import {
  REASON_CODE_VERDICT,
  VERDICT_PRECEDENCE,
  type ReasonCode,
  type Verdict,
} from "@link-necromancer/core/pure";
import {
  RESPONSE_BUDGET,
  byteSize,
  fitCheckLink,
  fitResurrectLink,
  fitScanPath,
  fitSeance,
  fitToBudget,
} from "../../src/output/budget.js";
import { sanitizePath, sanitizeText } from "../../src/output/sanitize.js";
import { summarize } from "../../src/output/summaries.js";
import { OUTPUT_SCHEMAS } from "../../src/tools/schemas.js";

const validator = new AjvJsonSchemaValidator();
const validate = {
  check_link: validator.getValidator(OUTPUT_SCHEMAS.check_link),
  resurrect_link: validator.getValidator(OUTPUT_SCHEMAS.resurrect_link),
  seance: validator.getValidator(OUTPUT_SCHEMAS.seance),
  scan_path: validator.getValidator(OUTPUT_SCHEMAS.scan_path),
};

function expectValid(tool: keyof typeof validate, payload: unknown): void {
  const r = validate[tool](payload);
  if (!r.valid) throw new Error(`${tool} payload fails its output schema: ${r.errorMessage}`);
}

const REASONS = Object.keys(REASON_CODE_VERDICT) as ReasonCode[];
const URL_CHARS = "abcXYZ0189-._~%/?=&#+!$'()*,;:@[]";

/** A URL as sanitizeUrl leaves it: ASCII, at most 2,048 characters, usually near the limit. */
const urlArb = fc
  .tuple(
    fc.constantFrom(...URL_CHARS),
    fc.oneof(
      { weight: 1, arbitrary: fc.integer({ min: 0, max: 2048 - 16 }) },
      { weight: 3, arbitrary: fc.integer({ min: 1900, max: 2048 - 16 }) },
    ),
    fc.constantFrom("http", "https"),
  )
  .map(([c, n, scheme]) => `${scheme}://e.example/${c.repeat(n)}`.slice(0, 2048));

/** A file path as sanitizePath leaves it. */
const pathArb = fc
  .tuple(fc.string({ unit: "binary", maxLength: 40 }), fc.integer({ min: 1, max: 40 }))
  .map(([s, n]) => sanitizePath(s.repeat(n)));

/** An Untrusted_Text body as the seance short diff leaves it. */
const diffTextArb = fc
  .tuple(fc.string({ unit: "binary", maxLength: 200 }), fc.integer({ min: 1, max: 100 }))
  .map(([s, n]) => sanitizeText(`${s}\n`.repeat(n), 2000));

const reasonArb = fc.constantFrom(...REASONS);
const isoDate = fc
  .date({ min: new Date("1990-01-01"), max: new Date("2100-01-01"), noInvalidDate: true })
  .map((d) => d.toISOString());
const timestampArb = fc.integer({ min: 19960101000000, max: 20991231235959 }).map(String);
const prob = fc.double({ min: 0, max: 1, noNaN: true });

const hopArb = fc.record({ url: urlArb, status: fc.integer({ min: 100, max: 599 }) });

const linkArb = fc
  .tuple(reasonArb, urlArb, urlArb, fc.option(fc.string({ maxLength: 200 }), { nil: undefined }))
  .chain(([reasonCode, url, canonicalUrl, fragment]) =>
    fc.record({
      url: fc.constant(url),
      canonicalUrl: fc.constant(canonicalUrl),
      ...(fragment !== undefined ? { fragment: fc.constant(sanitizeText(fragment, 200)) } : {}),
      verdict: fc.constant(REASON_CODE_VERDICT[reasonCode]),
      reasonCode: fc.constant(reasonCode),
      confidence: prob,
      unverified: fc.boolean(),
      dead: fc.constant(["vampire", "ghost", "zombie"].includes(REASON_CODE_VERDICT[reasonCode])),
      evidence: fc.record(
        {
          summary: fc.constant(summarize(reasonCode, {})),
          httpStatus: fc.integer({ min: 100, max: 599 }),
          redirectChain: fc.array(hopArb, { maxLength: 10, size: "max" }),
          dnsResult: fc.constantFrom("resolved" as const, "nxdomain" as const),
          rdapRegistrationDate: isoDate,
          ssrfRejected: fc.boolean(),
          parkingNs: fc.boolean(),
          pageSignatureMatch: fc.boolean(),
          softProbeStatus: fc.integer({ min: 100, max: 599 }),
          softProbeSimilarity: prob,
          seance: fc.record({ drift: prob, snapshotTimestamp: timestampArb, snapshotUrl: urlArb }),
        },
        { requiredKeys: ["summary"] },
      ),
    }),
  );

const fixArb = fc.oneof(
  fc.record({
    action: fc.constant("replace" as const),
    url: urlArb,
    source: fc.constantFrom(
      "live-redirect",
      "archived-redirect",
      "github-rename",
      "github-move",
      "sitemap",
    ) as fc.Arbitrary<string>,
    confidence: prob,
    autoApply: fc.boolean(),
    archived: fc.constant(false),
  }),
  fc.record({
    action: fc.constant("replace" as const),
    url: urlArb,
    source: fc.constant("snapshot-pin"),
    confidence: prob,
    autoApply: fc.boolean(),
    archived: fc.constant(true),
    snapshotDate: isoDate,
  }),
  fc.record({
    action: fc.constant("unlink" as const),
    source: fc.constant("unlink"),
    confidence: prob,
    autoApply: fc.boolean(),
    archived: fc.constant(false),
  }),
);

const checkArb = fc.record({ link: linkArb, droppedUrls: fc.nat(100) });
const resurrectArb = fc.record({
  link: linkArb,
  best: fc.option(fixArb, { nil: null }),
  alternatives: fc.array(fixArb, { maxLength: 5, size: "max" }),
  droppedUrls: fc.nat(100),
});
type LinkPayload = typeof linkArb extends fc.Arbitrary<infer L> ? L : never;
interface SeancePayload {
  link: LinkPayload;
  ran: boolean;
  reason?: "live-not-ok" | "no-capture";
  drift?: number;
  driftThreshold: number;
  drifted?: boolean;
  snapshotTimestamp?: string;
  snapshotUrl?: string;
  diff?: { untrusted: true; source: string; text: string; truncated: boolean; redactions: number };
  truncated: boolean;
  droppedUrls: number;
}

const seanceArb = fc
  .tuple(linkArb, fc.boolean())
  .chain(([link, ran]): fc.Arbitrary<SeancePayload> =>
    ran
      ? fc.record({
          link: fc.constant(link),
          ran: fc.constant(true),
          drift: prob,
          driftThreshold: prob,
          drifted: fc.boolean(),
          snapshotTimestamp: timestampArb,
          snapshotUrl: urlArb,
          diff: fc.record({
            untrusted: fc.constant(true as const),
            source: urlArb,
            text: diffTextArb,
            truncated: fc.boolean(),
            redactions: fc.nat(40),
          }),
          truncated: fc.boolean(),
          droppedUrls: fc.nat(100),
        })
      : fc.record({
          link: fc.constant(link),
          ran: fc.constant(false),
          reason: fc.constantFrom("live-not-ok" as const, "no-capture" as const),
          driftThreshold: prob,
          truncated: fc.constant(false),
          droppedUrls: fc.nat(100),
        }),
  );

const scanFindingArb = reasonArb.chain((reasonCode) =>
  fc.record(
    {
      canonicalUrl: urlArb,
      fragment: fc.string({ maxLength: 100 }).map((s) => sanitizeText(s, 100)),
      verdict: fc.constant(REASON_CODE_VERDICT[reasonCode]),
      reasonCode: fc.constant(reasonCode),
      confidence: prob,
      unverified: fc.boolean(),
      summary: fc.constant(summarize(reasonCode, {})),
      occurrenceCount: fc.integer({ min: 5, max: 10_000 }),
      occurrences: fc.array(
        fc.record({
          file: pathArb,
          line: fc.integer({ min: 1, max: 1e6 }),
          col: fc.integer({ min: 1, max: 1e4 }),
        }),
        {
          minLength: 1,
          maxLength: 5,
          size: "max",
        },
      ),
    },
    {
      requiredKeys: [
        "canonicalUrl",
        "verdict",
        "reasonCode",
        "confidence",
        "unverified",
        "summary",
        "occurrenceCount",
        "occurrences",
      ],
    },
  ),
);

const counts = fc.record(
  Object.fromEntries(VERDICT_PRECEDENCE.map((v) => [v, fc.nat(1000)])) as Record<
    Verdict,
    fc.Arbitrary<number>
  >,
);

const scanArb = fc.record(
  {
    path: pathArb,
    changedSince: fc.string({ unit: fc.constantFrom(..."abc/~^"), minLength: 1, maxLength: 200 }),
    filesScanned: fc.nat(1000),
    uniqueUrls: fc.nat(500),
    counts,
    skippedSeanceCount: fc.nat(500),
    skippedFiles: fc.record(
      {
        "outside-workspace": fc.nat(10),
        "too-large": fc.nat(10),
        binary: fc.nat(10),
        unreadable: fc.nat(10),
      },
      { requiredKeys: [] },
    ),
    findings: fc.array(scanFindingArb, { maxLength: 100, size: "max" }),
    truncated: fc.constant(false),
    omittedFindings: fc.nat(100),
    droppedUrls: fc.nat(100),
  },
  {
    requiredKeys: [
      "path",
      "filesScanned",
      "uniqueUrls",
      "counts",
      "skippedSeanceCount",
      "skippedFiles",
      "findings",
      "truncated",
      "omittedFindings",
      "droppedUrls",
    ],
  },
);

describe("Property 3: budget", () => {
  // Each property must also reach inputs that need reducing.
  let overBudget = 0;
  beforeEach(() => {
    overBudget = 0;
  });

  it("check_link payloads fit and stay valid", () => {
    fc.assert(
      fc.property(checkArb, (p) => {
        expectValid("check_link", p);
        if (byteSize(p) > RESPONSE_BUDGET) overBudget++;
        const out = fitCheckLink(p);
        expect(byteSize(out)).toBeLessThanOrEqual(RESPONSE_BUDGET);
        expectValid("check_link", out);
      }),
      { numRuns: 200 },
    );
    expect(overBudget).toBeGreaterThan(0);
  });

  it("resurrect_link payloads fit and stay valid", () => {
    fc.assert(
      fc.property(resurrectArb, (p) => {
        expectValid("resurrect_link", p);
        if (byteSize(p) > RESPONSE_BUDGET) overBudget++;
        const out = fitResurrectLink(p);
        expect(byteSize(out)).toBeLessThanOrEqual(RESPONSE_BUDGET);
        expectValid("resurrect_link", out);
      }),
      { numRuns: 200 },
    );
    expect(overBudget).toBeGreaterThan(0);
  });

  it("seance payloads fit and stay valid", () => {
    fc.assert(
      fc.property(seanceArb, (p) => {
        expectValid("seance", p);
        if (byteSize(p) > RESPONSE_BUDGET) overBudget++;
        const out = fitSeance(p);
        expect(byteSize(out)).toBeLessThanOrEqual(RESPONSE_BUDGET);
        expectValid("seance", out);
      }),
      { numRuns: 200 },
    );
    expect(overBudget).toBeGreaterThan(0);
  });

  it("scan_path payloads fit and stay valid", () => {
    fc.assert(
      fc.property(scanArb, (p) => {
        expectValid("scan_path", p);
        if (byteSize(p) > RESPONSE_BUDGET) overBudget++;
        const out = fitScanPath(p);
        expect(byteSize(out)).toBeLessThanOrEqual(RESPONSE_BUDGET);
        expectValid("scan_path", out);
      }),
      { numRuns: 200 },
    );
    expect(overBudget).toBeGreaterThan(0);
  }, 60_000);
});

describe("byteSize", () => {
  it("counts UTF-8 bytes of the JSON serialization", () => {
    expect(byteSize({ a: "é" })).toBe(Buffer.byteLength('{"a":"é"}', "utf8"));
    expect(byteSize({ a: "\u0000" })).toBe('{"a":"\\u0000"}'.length);
  });
});

describe("reduction order (R9.3)", () => {
  const long = (n: number): string => `https://e.example/${"a".repeat(n)}`;

  function bigLink(hops: number) {
    return {
      url: long(2000),
      canonicalUrl: long(2000),
      verdict: "wanderer" as const,
      reasonCode: "permanent-redirect" as const,
      confidence: 0.98,
      unverified: false,
      dead: false,
      evidence: {
        summary: summarize("permanent-redirect", {}),
        redirectChain: Array.from({ length: hops }, (_, i) => ({
          url: long(2030),
          status: i === hops - 1 ? 200 : 301,
        })),
      },
    };
  }

  it("leaves a payload that fits unchanged and not truncated", () => {
    const p = { link: bigLink(3), droppedUrls: 0 };
    const out = fitCheckLink(p);
    expect(out).toEqual(p);
    expect(out).not.toHaveProperty("truncated");
  });

  it("does not mutate its input", () => {
    const p = { link: bigLink(10), droppedUrls: 0 };
    const copy = structuredClone(p);
    fitCheckLink(p);
    expect(p).toEqual(copy);
  });

  it("first keeps only the first and last redirect hop", () => {
    const p = { link: bigLink(10), droppedUrls: 0, truncated: false };
    expect(byteSize(p)).toBeGreaterThan(RESPONSE_BUDGET);
    const out = fitCheckLink(p);
    expect(out.link.evidence.redirectChain).toEqual([
      p.link.evidence.redirectChain[0],
      p.link.evidence.redirectChain[9],
    ]);
    expect(out.truncated).toBe(true);
  });

  it("resurrect_link: hops first, then alternatives from the end", () => {
    const fix = (i: number) => ({
      action: "replace" as const,
      url: long(2030) + i,
      source: "sitemap",
      confidence: 0.7,
      autoApply: false,
      archived: false,
    });
    const p = {
      link: bigLink(10),
      best: fix(0),
      alternatives: [1, 2, 3, 4, 5].map(fix),
      droppedUrls: 0,
    };
    p.link.url = long(2030);
    p.link.canonicalUrl = long(2030);
    // Pad the summary-free parts so trimming hops alone is not enough.
    const padded = { ...p, link: { ...p.link, fragment: "f".repeat(8000) }, truncated: false };
    const out = fitResurrectLink(padded);
    expect(out.link.evidence.redirectChain).toHaveLength(2);
    expect(out.alternatives.length).toBeLessThan(5);
    expect(out.alternatives).toEqual(padded.alternatives.slice(0, out.alternatives.length));
    expect(out.best).toEqual(padded.best);
    expect(out.truncated).toBe(true);
    expect(byteSize(out)).toBeLessThanOrEqual(RESPONSE_BUDGET);
  });

  it("seance: hops first, then the diff is halved on a line boundary", () => {
    const lines = Array.from({ length: 40 }, (_, i) => `+${"€".repeat(48)}${i}`);
    const p = {
      link: { ...bigLink(10), fragment: "f".repeat(9000) },
      ran: true,
      drift: 0.7,
      driftThreshold: 0.6,
      drifted: true,
      snapshotTimestamp: "20200101000000",
      snapshotUrl: long(2000),
      diff: {
        untrusted: true as const,
        source: long(2000),
        text: lines.join("\n"),
        truncated: false,
        redactions: 0,
      },
      truncated: false,
      droppedUrls: 0,
    };
    const out = fitSeance(p);
    expect(out.link.evidence.redirectChain).toHaveLength(2);
    expect(out.diff).toBeDefined();
    const kept = (out.diff as { text: string }).text.split("\n");
    expect(kept.length).toBeLessThan(40);
    expect(kept).toEqual(lines.slice(0, kept.length));
    expect(out.diff?.truncated).toBe(true);
    expect(out.truncated).toBe(true);
    expect(byteSize(out)).toBeLessThanOrEqual(RESPONSE_BUDGET);
  });

  it("scan_path: occurrences to 1, then findings from the end, counting omitted findings", () => {
    const finding = (i: number) => ({
      canonicalUrl: long(1500) + i,
      verdict: "ghost" as const,
      reasonCode: "http-404" as const,
      confidence: 0.95,
      unverified: false,
      summary: summarize("http-404", {}),
      occurrenceCount: 9,
      occurrences: Array.from({ length: 5 }, (_, j) => ({
        file: `${"d".repeat(400)}/${j}.md`,
        line: j + 1,
        col: 1,
      })),
    });
    const p = {
      path: ".",
      filesScanned: 10,
      uniqueUrls: 30,
      counts: { vampire: 0, ghost: 30, zombie: 0, wanderer: 0, alive: 0, unknown: 0 },
      skippedSeanceCount: 0,
      skippedFiles: {},
      findings: Array.from({ length: 30 }, (_, i) => finding(i)),
      truncated: false,
      omittedFindings: 0,
      droppedUrls: 0,
    };
    const out = fitScanPath(p);
    expect(out.truncated).toBe(true);
    expect(out.omittedFindings).toBe(30 - out.findings.length);
    expect(out.findings.length).toBeGreaterThan(0);
    for (const [i, f] of out.findings.entries()) {
      expect(f.occurrences).toEqual(p.findings[i].occurrences.slice(0, 1));
      expect(f.canonicalUrl).toBe(p.findings[i].canonicalUrl);
      expect(f.occurrenceCount).toBe(9);
    }
    expect(byteSize(out)).toBeLessThanOrEqual(RESPONSE_BUDGET);
    // One more finding would not have fitted.
    const oneMore = {
      ...out,
      findings: [
        ...out.findings,
        { ...p.findings[out.findings.length], occurrences: p.findings[0].occurrences.slice(0, 1) },
      ],
    };
    expect(byteSize(oneMore)).toBeGreaterThan(RESPONSE_BUDGET);
  });

  it("scan_path: stops after reducing occurrences when that is enough", () => {
    const p = {
      path: ".",
      filesScanned: 1,
      uniqueUrls: 10,
      counts: { vampire: 0, ghost: 10, zombie: 0, wanderer: 0, alive: 0, unknown: 0 },
      skippedSeanceCount: 0,
      skippedFiles: {},
      findings: Array.from({ length: 10 }, (_, i) => ({
        canonicalUrl: `https://e.example/${i}`,
        verdict: "ghost" as const,
        reasonCode: "http-404" as const,
        confidence: 0.95,
        unverified: false,
        summary: summarize("http-404", {}),
        occurrenceCount: 5,
        occurrences: Array.from({ length: 5 }, (_, j) => ({
          file: `${"p".repeat(500)}${j}`,
          line: 1,
          col: 1,
        })),
      })),
      truncated: false,
      omittedFindings: 0,
      droppedUrls: 0,
    };
    expect(byteSize(p)).toBeGreaterThan(RESPONSE_BUDGET);
    const out = fitScanPath(p);
    expect(out.findings).toHaveLength(10);
    expect(out.omittedFindings).toBe(0);
    for (const f of out.findings) expect(f.occurrences).toHaveLength(1);
    expect(out.truncated).toBe(true);
  });

  it("falls back to the counts-only form when every step is exhausted", () => {
    const p = { list: ["x".repeat(30_000)], truncated: false };
    const out = fitToBudget(p, [], (q) => ({ ...q, list: [], truncated: true }));
    expect(out).toEqual({ list: [], truncated: true });
  });

  it("applies steps in order and repeats a step until it no longer helps", () => {
    const calls: string[] = [];
    const p = { items: Array.from({ length: 10 }, () => "y".repeat(5000)), truncated: false };
    const out = fitToBudget(
      p,
      [
        (_q) => {
          calls.push("noop");
          return false;
        },
        (q) => {
          calls.push("pop");
          return q.items.pop() !== undefined;
        },
      ],
      (q) => q,
    );
    expect(calls[0]).toBe("noop");
    expect(calls.filter((c) => c === "pop").length).toBe(6);
    expect(out.items).toHaveLength(4);
    expect(out.truncated).toBe(true);
  });
});
