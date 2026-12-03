import { describe, expect, it } from "vitest";
import { LabelError, parseLabels } from "../src/labels.js";

const valid = {
  url: "https://www.w3.org/standards/",
  expected: "alive",
  note: "200, page titled Standards.",
  confirmed: false,
};

describe("parseLabels", () => {
  it("accepts a well-formed list", () => {
    const entries = parseLabels([valid, { ...valid, url: "https://www.w3.org/gone", expected: "ghost", linkedAt: "2020-05-01" }]);
    expect(entries).toEqual([
      { url: "https://www.w3.org/standards/", expected: "alive", note: "200, page titled Standards.", confirmed: false },
      {
        url: "https://www.w3.org/gone",
        expected: "ghost",
        note: "200, page titled Standards.",
        confirmed: false,
        linkedAt: "2020-05-01",
      },
    ]);
  });

  it.each([["dead"], ["Ghost"], [""], [3], [null]])("rejects an entry whose expected value is %j", (expected) => {
    expect(() => parseLabels([valid, { ...valid, url: "https://www.w3.org/x", expected }])).toThrow(LabelError);
    expect(() => parseLabels([valid, { ...valid, url: "https://www.w3.org/x", expected }])).toThrow(/entry 2.*expected/);
  });

  it("rejects an entry with no expected value", () => {
    const { expected: _expected, ...rest } = valid;
    expect(() => parseLabels([rest])).toThrow(/entry 1.*expected/);
  });

  it("rejects a list that is not an array", () => {
    expect(() => parseLabels({ entries: [valid] })).toThrow(LabelError);
  });

  it("rejects a non-http(s) URL", () => {
    expect(() => parseLabels([{ ...valid, url: "ftp://ftp.example.org/" }])).toThrow(/entry 1.*url/);
  });

  it("rejects a missing or non-boolean confirmed field", () => {
    const { confirmed: _confirmed, ...rest } = valid;
    expect(() => parseLabels([rest])).toThrow(/entry 1.*confirmed/);
    expect(() => parseLabels([{ ...valid, confirmed: "yes" }])).toThrow(/entry 1.*confirmed/);
  });

  it("rejects an empty note", () => {
    expect(() => parseLabels([{ ...valid, note: " " }])).toThrow(/entry 1.*note/);
  });

  it("rejects a linkedAt that is not a date", () => {
    expect(() => parseLabels([{ ...valid, linkedAt: "last spring" }])).toThrow(/entry 1.*linkedAt/);
  });

  it("rejects a URL listed twice", () => {
    expect(() => parseLabels([valid, valid])).toThrow(/entry 2.*twice/);
  });

  it("rejects unknown fields so typos do not pass silently", () => {
    expect(() => parseLabels([{ ...valid, expect: "ghost" }])).toThrow(/entry 1.*expect/);
  });
});
