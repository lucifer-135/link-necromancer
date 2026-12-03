import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { REASON_CODE_VERDICT, type ReasonCode } from "@link-necromancer/core/pure";
import { SUMMARIES, summarize, type SummaryInput } from "../../src/output/summaries.js";

const ALL_CODES = Object.keys(REASON_CODE_VERDICT) as ReasonCode[];

/** Fixed values with the same presence pattern as `input`. */
function reference(input: SummaryInput): SummaryInput {
  return {
    ...(input.httpStatus !== undefined ? { httpStatus: 404 } : {}),
    ...(input.rdapRegistrationDate !== undefined
      ? { rdapRegistrationDate: new Date("2024-03-01T00:00:00Z") }
      : {}),
    ...(input.drift !== undefined ? { drift: 0.5 } : {}),
    ...(input.hops !== undefined ? { hops: 3 } : {}),
  };
}

/** Collapse every run of digits so only the template text is compared. */
function mask(s: string): string {
  return s.replace(/[0-9]+/g, "0");
}

const validInput: fc.Arbitrary<SummaryInput> = fc.record(
  {
    httpStatus: fc.integer({ min: 100, max: 599 }),
    rdapRegistrationDate: fc.date({
      min: new Date("1990-01-01"),
      max: new Date("2100-01-01"),
      noInvalidDate: true,
    }),
    drift: fc.double({ min: 0, max: 1, noNaN: true }),
    hops: fc.integer({ min: 0, max: 10 }),
  },
  { requiredKeys: [] },
);

const junkInput: fc.Arbitrary<SummaryInput> = fc.record(
  {
    httpStatus: fc.oneof(fc.integer(), fc.double()),
    rdapRegistrationDate: fc.date(),
    drift: fc.double(),
    hops: fc.oneof(fc.integer(), fc.double()),
  },
  { requiredKeys: [] },
);
describe("SUMMARIES", () => {
  it("has an entry for every ReasonCode and nothing else", () => {
    expect(Object.keys(SUMMARIES).sort()).toEqual([...ALL_CODES].sort());
  });

  it("gives the design's example sentences", () => {
    expect(summarize("http-404", {})).toBe("The server answered 404 Not Found.");
    expect(
      summarize("domain-reregistered", { rdapRegistrationDate: new Date("2024-03-01T12:00:00Z") }),
    ).toBe("The domain was registered again on 2024-03-01, after the link was added.");
    expect(summarize("http-5xx", { httpStatus: 503 })).toBe(
      "The server answered 503. This is treated as unknown, not dead.",
    );
    expect(summarize("skipped", {})).toBe(
      "The link was not checked: reserved name, private address, ignored by config, or DNS error.",
    );
  });

  it("formats drift with two decimals", () => {
    expect(summarize("content-drift", { drift: 0.734 })).toContain("0.73");
  });

  it("names the hijack category when it is known", () => {
    expect(summarize("page-hijacked", { hijackCategory: "gambling" })).toBe(
      "The page now shows gambling content that the archived copy did not have, so someone else has taken it over.",
    );
    expect(summarize("page-hijacked", { hijackCategory: "payday-loans" })).toContain("payday loan ads");
    expect(summarize("page-hijacked", {})).toContain("gambling, adult, pharmacy or payday-loan spam");
  });

  it("leaves out numbers that are not valid", () => {
    expect(summarize("http-5xx", { httpStatus: Number.NaN })).not.toMatch(/NaN|undefined|Infinity/);
    expect(summarize("http-5xx", { httpStatus: 42 })).not.toContain("42");
    expect(summarize("content-drift", { drift: Number.POSITIVE_INFINITY })).not.toMatch(
      /Infinity|NaN/,
    );
    expect(
      summarize("domain-reregistered", { rdapRegistrationDate: new Date(Number.NaN) }),
    ).not.toMatch(/NaN|Invalid/);
  });
});

describe("Property 11: summary templates", () => {
  it("for every reason code and valid input, only digits, '.', '-' and ISO dates vary", () => {
    fc.assert(
      fc.property(fc.constantFrom(...ALL_CODES), validInput, (code, input) => {
        const out = summarize(code, input);
        expect(mask(out)).toBe(mask(summarize(code, reference(input))));
        const values = out.match(/[0-9][0-9.\-]*[0-9]|[0-9]/g) ?? [];
        for (const v of values) expect(v).toMatch(/^(\d{4}-\d{2}-\d{2}|\d+(\.\d+)?)$/);
      }),
      { numRuns: 1000 },
    );
  });

  it("for any input, the sentence is short, ends with a period and shows no invalid number", () => {
    fc.assert(
      fc.property(fc.constantFrom(...ALL_CODES), junkInput, (code, input) => {
        const out = summarize(code, input);
        expect(out.length).toBeGreaterThan(0);
        expect(out.length).toBeLessThanOrEqual(300);
        expect(out.endsWith(".")).toBe(true);
        expect(out).not.toMatch(/NaN|undefined|null|Infinity|Invalid|\de[+-]?\d/);
        // An invalid value is left out, so the sentence is the template for
        // some subset of the supplied fields.
        const ref = reference(input);
        const keys = Object.keys(ref) as Array<keyof SummaryInput>;
        const variants = new Set<string>();
        for (let m = 0; m < 1 << keys.length; m++) {
          const subset: SummaryInput = {};
          keys.forEach((k, i) => {
            if (m & (1 << i)) Object.assign(subset, { [k]: ref[k] });
          });
          variants.add(mask(summarize(code, subset)));
        }
        expect(variants.has(mask(out))).toBe(true);
      }),
      { numRuns: 1000 },
    );
  });

  it("never calls a link invented, fabricated or fake", () => {
    for (const code of ALL_CODES) {
      for (const input of [
        {},
        { httpStatus: 500, rdapRegistrationDate: new Date("2020-01-01"), drift: 0.9, hops: 2 },
      ]) {
        expect(summarize(code, input)).not.toMatch(/invented|fabricated|hallucinat|fake/i);
      }
    }
  });
});
