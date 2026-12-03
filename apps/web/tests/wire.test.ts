import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { extractUrls } from "@link-necromancer/core";
import type { BlameProvider } from "@link-necromancer/core/pure";
import type { Evidence, Finding, Occurrence } from "@link-necromancer/core/pure";
import type { ReasonCode, Verdict } from "@link-necromancer/core/pure";
import {
  decodeFinding,
  decodeOccurrence,
  encodeFinding,
  findingKey,
  WireDecodeError,
} from "../lib/wire";

const VERDICTS: Verdict[] = ["vampire", "ghost", "zombie", "wanderer", "alive", "unknown"];
const REASONS: ReasonCode[] = [
  "domain-reregistered",
  "http-404",
  "content-drift",
  "https-upgrade",
  "ok",
  "timeout",
];

const date = fc.date({
  noInvalidDate: true,
  min: new Date("1990-01-01"),
  max: new Date("2100-01-01"),
});
const num = fc.double({ min: 0, max: 1, noNaN: true }).filter((n) => !Object.is(n, -0));
const range = fc.record({ start: fc.nat(), end: fc.nat() });

const occurrenceArb: fc.Arbitrary<Occurrence> = fc
  .record({
    url: fc.webUrl(),
    rawUrl: fc.string(),
    canonicalUrl: fc.webUrl(),
    fragment: fc.option(fc.string(), { nil: undefined }),
    file: fc.string(),
    line: fc.nat(),
    col: fc.nat(),
    byteRange: range,
    nodeRange: range,
    openTagEnd: fc.option(fc.nat(), { nil: undefined }),
    kind: fc.constantFrom(
      "inline-link",
      "image",
      "autolink",
      "bare-url",
      "html-href",
      "html-src",
      "pkg-field",
    ),
    linkText: fc.string(),
    linkedAt: fc.option(date, { nil: undefined }),
  })
  .map(({ openTagEnd, ...rest }) => (openTagEnd === undefined ? rest : { ...rest, openTagEnd }));

const evidenceArb: fc.Arbitrary<Evidence> = fc.record(
  {
    httpStatus: fc.integer({ min: 100, max: 999 }),
    redirectChain: fc.array(
      fc.record({ url: fc.webUrl(), status: fc.integer({ min: 300, max: 399 }) }),
    ),
    dnsResult: fc.constantFrom("resolved" as const, "nxdomain" as const),
    rdapRegistrationDate: date,
    ssrfRejected: fc.boolean(),
    seance: fc.record({
      snapshotTimestamp: fc.stringMatching(/^\d{14}$/),
      snapshotUrl: fc.webUrl(),
      drift: num,
      liveText: fc.string(),
      archiveText: fc.string(),
      wordDiff: fc.string(),
    }),
    parkingNs: fc.boolean(),
    pageSignatureMatch: fc.boolean(),
    softProbeStatus: fc.integer({ min: 100, max: 599 }),
    softProbeSimilarity: num,
  },
  { requiredKeys: [] },
);

const findingArb: fc.Arbitrary<Finding> = fc.record({
  canonicalUrl: fc.webUrl(),
  fragment: fc.option(fc.string(), { nil: undefined }),
  occurrences: fc.array(occurrenceArb, { maxLength: 3 }),
  verdict: fc.constantFrom(...VERDICTS),
  reasonCode: fc.constantFrom(...REASONS),
  confidence: num,
  unverified: fc.boolean(),
  evidence: evidenceArb,
  fixes: fc.array(
    fc.record(
      {
        url: fc.webUrl(),
        confidence: num,
        source: fc.constantFrom(
          "live-redirect" as const,
          "snapshot-pin" as const,
          "unlink" as const,
        ),
        autoApply: fc.boolean(),
        style: fc.constantFrom("replace" as const, "annotate" as const),
      },
      { requiredKeys: ["url", "confidence", "source", "autoApply"] },
    ),
    { maxLength: 3 },
  ),
  candidates: fc.array(
    fc.record({
      verdict: fc.constantFrom(...VERDICTS),
      reasonCode: fc.constantFrom(...REASONS),
      confidence: num,
    }),
    { maxLength: 3 },
  ),
  reRegistrationSignal: fc.boolean(),
});

/** fast-check builds records with a null prototype; rebuild them as plain objects, keeping Dates. */
function plain<T>(v: T): T {
  if (v instanceof Date || v === null || typeof v !== "object") return v;
  if (Array.isArray(v)) return v.map(plain) as T;
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v)) out[k] = plain(x);
  return out as T;
}

describe("wire codec", () => {
  it("property 20: decode(JSON(encode(f))) deep-equals f", () => {
    fc.assert(
      fc.property(findingArb.map(plain), (f) => {
        const back = decodeFinding(JSON.parse(JSON.stringify(encodeFinding(f))));
        expect(back).toStrictEqual(f);
      }),
      { numRuns: 300 },
    );
  });

  it("encodes the Date fields as ISO strings", () => {
    const f: Finding = {
      canonicalUrl: "https://e.example/",
      fragment: undefined,
      occurrences: [],
      verdict: "vampire",
      reasonCode: "domain-reregistered",
      confidence: 0.9,
      unverified: false,
      evidence: { rdapRegistrationDate: new Date("2023-05-10T00:00:00Z") },
      fixes: [],
      candidates: [],
      reRegistrationSignal: true,
    };
    const w = encodeFinding(f);
    expect(w.evidence.rdapRegistrationDate).toBe("2023-05-10T00:00:00.000Z");
  });

  it("decodes an occurrence and rejects an invalid date string", () => {
    const base = {
      url: "https://e.example/a",
      rawUrl: "https://e.example/a",
      canonicalUrl: "https://e.example/a",
      file: "README.md",
      line: 1,
      col: 1,
      byteRange: { start: 0, end: 1 },
      nodeRange: { start: 0, end: 1 },
      kind: "bare-url" as const,
      linkText: "",
    };
    const ok = decodeOccurrence({
      ...base,
      fragment: undefined,
      linkedAt: "2019-03-12T00:00:00.000Z",
    });
    expect(ok.linkedAt).toEqual(new Date("2019-03-12T00:00:00.000Z"));
    expect(Object.prototype.hasOwnProperty.call(ok, "fragment")).toBe(true);
    expect(() =>
      decodeOccurrence({ ...base, fragment: undefined, linkedAt: "not a date" }),
    ).toThrow(WireDecodeError);
  });
});

describe("findingKey", () => {
  const noBlame: BlameProvider = { getLinkedAt: async () => null };

  it("is canonicalUrl + '#' + fragment", () => {
    expect(findingKey("https://e.example/a", undefined)).toBe("https://e.example/a#");
    expect(findingKey("https://e.example/a", "intro")).toBe("https://e.example/a#intro");
  });

  it("groups core occurrences the way core keys findings", async () => {
    const md = [
      "[a](https://e.example/page#intro)",
      "[b](https://E.example/page#intro)",
      "[c](https://e.example/page#other)",
      "[d](https://e.example/page)",
    ].join("\n");
    const occ = await extractUrls(Buffer.from(md), "README.md", noBlame, {});
    const keys = occ.map((o) => findingKey(o.canonicalUrl, o.fragment));
    expect(keys[0]).toBe(keys[1]);
    expect(new Set(keys).size).toBe(3);
    for (const o of occ)
      expect(findingKey(o.canonicalUrl, o.fragment)).toBe(`${o.canonicalUrl}#${o.fragment ?? ""}`);
  });
});
