import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { alignTexts, MAX_EDIT_LENGTH, type Run } from "../../lib/compare/align";
import { LIMITS } from "../../lib/config";

const join = (runs: Run[]) => runs.map((r) => r.text).join("");
const sames = (runs: Run[]) => runs.filter((r) => r.change === "same").map((r) => r.text);

describe("alignTexts", () => {
  it("marks removed passages on the then side and added passages on the now side", () => {
    const a = alignTexts(
      "The quick brown fox jumps over the lazy dog and runs into the forest today",
      "The quick brown fox jumps over the sleepy cat and runs into the forest today",
    );
    expect(a.status).toBe("aligned");
    if (a.status !== "aligned") return;
    expect(a.then.filter((r) => r.change === "removed").map((r) => r.text.trim())).toEqual([
      "lazy dog",
    ]);
    expect(a.now.filter((r) => r.change === "added").map((r) => r.text.trim())).toEqual([
      "sleepy cat",
    ]);
  });

  it("absorbs a same run of at most 2 words between two changes into the change", () => {
    const a = alignTexts(
      "alpha one two beta tail words here",
      "gamma one two delta tail words here",
    );
    expect(a.status).toBe("aligned");
    if (a.status !== "aligned") return;
    expect(a.then[0]).toEqual({ text: "alpha one two beta", change: "removed" });
    expect(a.now[0]).toEqual({ text: "gamma one two delta", change: "added" });
    expect(a.then[1]).toEqual({ text: " tail words here", change: "same" });
  });

  it("keeps a same run of 3 words between two changes", () => {
    const a = alignTexts("alpha one two three beta", "gamma one two three delta");
    expect(a.status).toBe("aligned");
    if (a.status !== "aligned") return;
    expect(sames(a.then).map((s) => s.trim())).toEqual(["one two three"]);
    expect(a.then.map((r) => r.change)).toEqual(["removed", "same", "removed"]);
  });

  it("does not absorb a short same run at the start or end", () => {
    const a = alignTexts("one alpha two", "one beta two");
    expect(a.status).toBe("aligned");
    if (a.status !== "aligned") return;
    expect(a.then.map((r) => r.change)).toEqual(["same", "removed", "same"]);
    expect(a.now.map((r) => r.change)).toEqual(["same", "added", "same"]);
  });

  it("returns identical texts as one same run on each side", () => {
    expect(alignTexts("same text here", "same text here")).toEqual({
      status: "aligned",
      then: [{ text: "same text here", change: "same" }],
      now: [{ text: "same text here", change: "same" }],
    });
    expect(alignTexts("", "")).toEqual({ status: "aligned", then: [], now: [] });
  });

  it("returns too-different when either text exceeds 60,000 characters", () => {
    expect(LIMITS.align.maxChars).toBe(60_000);
    const long = "word ".repeat(12_001);
    expect(long.length).toBeGreaterThan(60_000);
    expect(alignTexts(long, "short")).toEqual({ status: "too-different" });
    expect(alignTexts("short", long)).toEqual({ status: "too-different" });
    const exact = "a".repeat(60_000);
    expect(alignTexts(exact, exact).status).toBe("aligned");
  });

  it("returns too-different when diff gives up", () => {
    const words = (prefix: string) =>
      Array.from({ length: 400 }, (_, i) => `${prefix}${i}`).join(" ");
    expect(MAX_EDIT_LENGTH).toBeGreaterThan(0);
    expect(alignTexts(words("a"), words("b"), { ...LIMITS.align, maxEditLength: 10 })).toEqual({
      status: "too-different",
    });
  });

  it("property 9: aligned runs rebuild both texts exactly and share the same runs", () => {
    const text = fc
      .array(fc.constantFrom("a", "b", "c", "dd", "e f", " ", "  ", "\n", ".", "é", "x y z"), {
        maxLength: 40,
      })
      .map((parts) => parts.join(""));
    fc.assert(
      fc.property(text, text, (t, n) => {
        const a = alignTexts(t, n);
        if (a.status !== "aligned") return;
        expect(join(a.then)).toBe(t);
        expect(join(a.now)).toBe(n);
        expect(a.then.some((r) => r.change === "added")).toBe(false);
        expect(a.now.some((r) => r.change === "removed")).toBe(false);
        expect(sames(a.then)).toEqual(sames(a.now));
        for (const side of [a.then, a.now]) {
          for (const r of side) expect(r.text.length).toBeGreaterThan(0);
          for (let i = 1; i < side.length; i++) {
            if (side[i].change !== "same") expect(side[i].change).not.toBe(side[i - 1].change);
          }
        }
      }),
      { numRuns: 500 },
    );
  });

  it("property 9 holds for arbitrary unicode strings", () => {
    fc.assert(
      fc.property(
        fc.string({ unit: "grapheme", maxLength: 60 }),
        fc.string({ unit: "grapheme", maxLength: 60 }),
        (t, n) => {
          const a = alignTexts(t, n);
          if (a.status !== "aligned") return;
          expect(join(a.then)).toBe(t);
          expect(join(a.now)).toBe(n);
          expect(sames(a.then)).toEqual(sames(a.now));
        },
      ),
      { numRuns: 300 },
    );
  });
});
