import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { MAX_URLS_PER_REPO, sampleUrls } from "../src/sample.js";

const sha = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");

const urls = Array.from({ length: 250 }, (_, i) => `https://example.org/page/${i}`);

describe("sampleUrls", () => {
  it("caps at 100 by default", () => {
    expect(MAX_URLS_PER_REPO).toBe(100);
    expect(sampleUrls("o/r", urls)).toHaveLength(100);
  });

  it("returns every URL when there are fewer than the cap", () => {
    const few = urls.slice(0, 7);
    expect([...sampleUrls("o/r", few)].sort()).toEqual([...few].sort());
  });

  it("chooses by ascending SHA-256 of slug, newline, URL", () => {
    const expected = [...urls]
      .sort((a, b) => (sha(`o/r\n${a}`) < sha(`o/r\n${b}`) ? -1 : 1))
      .slice(0, 100);
    expect(sampleUrls("o/r", urls)).toEqual(expected);
  });

  it("is deterministic and independent of input order", () => {
    const reversed = [...urls].reverse();
    expect(sampleUrls("o/r", reversed)).toEqual(sampleUrls("o/r", urls));
  });

  it("depends on the slug", () => {
    expect(sampleUrls("o/r", urls)).not.toEqual(sampleUrls("o/other", urls));
  });

  it("counts each URL once", () => {
    const doubled = [...urls.slice(0, 3), ...urls.slice(0, 3)];
    expect(sampleUrls("o/r", doubled)).toHaveLength(3);
  });

  it("honours a smaller max and rejects a bad one", () => {
    expect(sampleUrls("o/r", urls, 5)).toEqual(sampleUrls("o/r", urls).slice(0, 5));
    expect(sampleUrls("o/r", urls, 0)).toEqual([]);
    expect(() => sampleUrls("o/r", urls, -1)).toThrow(RangeError);
    expect(() => sampleUrls("o/r", urls, 1.5)).toThrow(RangeError);
  });
});
