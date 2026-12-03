import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseLabels } from "../src/labels.js";

const raw: unknown = JSON.parse(readFileSync(new URL("../links.json", import.meta.url), "utf8"));

describe("links.json", () => {
  it("is a valid labelled list", () => {
    expect(() => parseLabels(raw)).not.toThrow();
  });

  it("holds about 100 entries", () => {
    const entries = parseLabels(raw);
    expect(entries.length).toBeGreaterThanOrEqual(90);
    expect(entries.length).toBeLessThanOrEqual(110);
  });

  it("uses no reserved or local host names", () => {
    for (const { url } of parseLabels(raw)) {
      const host = new URL(url).hostname;
      expect(host).not.toMatch(/(^|\.)(example\.[a-z]+|test|invalid|localhost)$/);
      expect(host).toContain(".");
    }
  });
});
