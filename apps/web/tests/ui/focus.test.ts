import { describe, expect, it } from "vitest";
import { nextRowIndex, restoreTarget, rowAfterFilter } from "../../lib/ui/focus";

const rows = (...keys: string[]) => keys.map((key) => ({ key }));

describe("nextRowIndex", () => {
  it("moves down and up by one", () => {
    expect(nextRowIndex(2, "ArrowDown", 5)).toBe(3);
    expect(nextRowIndex(2, "ArrowUp", 5)).toBe(1);
  });

  it("stops at both ends without wrapping", () => {
    expect(nextRowIndex(0, "ArrowUp", 5)).toBe(0);
    expect(nextRowIndex(4, "ArrowDown", 5)).toBe(4);
  });

  it("jumps with Home and End from anywhere, including the ends", () => {
    expect(nextRowIndex(3, "Home", 5)).toBe(0);
    expect(nextRowIndex(0, "Home", 5)).toBe(0);
    expect(nextRowIndex(1, "End", 5)).toBe(4);
    expect(nextRowIndex(4, "End", 5)).toBe(4);
  });

  it("keeps the index for other keys", () => {
    expect(nextRowIndex(2, "a", 5)).toBe(2);
    expect(nextRowIndex(2, "Enter", 5)).toBe(2);
  });

  it("returns -1 for an empty ledger and clamps an out-of-range current", () => {
    expect(nextRowIndex(0, "ArrowDown", 0)).toBe(-1);
    expect(nextRowIndex(-1, "ArrowDown", 3)).toBe(0);
    expect(nextRowIndex(-1, "ArrowUp", 3)).toBe(0);
    expect(nextRowIndex(9, "ArrowUp", 3)).toBe(1);
    expect(nextRowIndex(9, "x", 3)).toBe(2);
  });

  it("handles a single row", () => {
    for (const k of ["ArrowUp", "ArrowDown", "Home", "End"]) expect(nextRowIndex(0, k, 1)).toBe(0);
  });
});

describe("rowAfterFilter", () => {
  it("keeps the selection when it is still visible", () => {
    expect(rowAfterFilter("b", rows("a", "b", "c"))).toBe("b");
  });

  it("moves to the first visible row when the selection is filtered out", () => {
    expect(rowAfterFilter("z", rows("a", "b"))).toBe("a");
  });

  it("selects the first row when nothing was selected", () => {
    expect(rowAfterFilter(undefined, rows("a", "b"))).toBe("a");
  });

  it("returns undefined when filters hide every row", () => {
    expect(rowAfterFilter("a", [])).toBeUndefined();
  });
});

describe("restoreTarget", () => {
  it("returns the opener row", () => {
    expect(restoreTarget("b", rows("a", "b", "c"))).toBe("b");
  });

  it("falls back to the first row when the opener is gone, or undefined when empty", () => {
    expect(restoreTarget("z", rows("a", "b"))).toBe("a");
    expect(restoreTarget(undefined, rows("a"))).toBe("a");
    expect(restoreTarget("a", [])).toBeUndefined();
  });
});
